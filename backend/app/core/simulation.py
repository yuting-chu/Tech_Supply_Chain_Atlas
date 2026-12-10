"""
供應鏈衝擊傳導與系統性風險分析引擎 (Econometric Ghosh + Comonotonic Bottleneck + Channel-Aware DIO Engine)
===========================================================================================================
基於：
1. Ghosh 供給驅動投入產出架構 (Supply-Driven Input-Output Matrix)、快速 DAG 拓撲求解、譜半徑 rho(T) 與矩陣範數 (||T||_1, ||T||_inf)
2. 通道分離與物理存貨耗盡模型 (Channel-Aware Physical Excess-Duration Depletion)：
   - 嚴格區分 5 大實體/會計傳導通道：CONSUMABLE_OPEX / COMPONENT_BOM / CAPEX_EQUIPMENT / RND_IP_LICENSE / CAPEX_INFRA
   - 徹底修正交期符號反轉 (長交期代表切換剛性上升，而非免費緩衝)；在途運輸緩衝嚴格物理封頂 (<= 14~21 天)
   - 移除人為 0.40 剛性下限，完整反映 [0.01, 0.85] CES 替代彈性區間與跨階累積時滯 (Cumulative Upstream Lag)
3. 嚴格 Fréchet-Hoeffding 單源共單調瓶頸傳導 (max_g) + 同次產業份額加權 CES 替代合成：
   - 徹底消除單一外生衝擊在菱形路徑上誤用獨立聯集 1 - prod(1 - s_i * tau_ij) 所造成之重複膨脹與單調性反轉
   - 決定性最高衝擊瓶頸路徑追蹤 (max-product DP within max_depth) 並輸出 active_propagation_edge_ids
4. 無偏附加價值風險值 (VAaR)、營業利益風險值 (OPaR)、營收風險值 (Revenue at Risk) 與自有/外溢拆解 (Own vs. Spillover VAaR)，
   支援 ttm 與 through_the_cycle 兩種利潤率基準，並以 entity_scope / segment_revenue_ratio / segment_*_margin_pct 嚴格隔離範疇。
"""

from __future__ import annotations

import json
import logging
import sqlite3
from collections import deque
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple, Union

import numpy as np
from scipy import sparse
from scipy.sparse.linalg import spsolve

logger = logging.getLogger(__name__)

BASE_DIR = Path(__file__).resolve().parent.parent.parent
DB_PATH = BASE_DIR / "atlas.db"

# 納入物理/技術衝擊傳導之有向邊類型 (全數已正規化為 上游供給者 -> 下游需求者)
PROPAGATION_RELATION_TYPES = ("SUPPLIES_TO", "LICENSES_TO", "CO_DEVELOPS")
VALID_FLOW_CHANNELS = (
    "CONSUMABLE_OPEX",
    "COMPONENT_BOM",
    "CAPEX_EQUIPMENT",
    "RND_IP_LICENSE",
    "CAPEX_INFRA",
)


def get_db_connection(db_path: Optional[Path] = None) -> sqlite3.Connection:
    conn = sqlite3.connect(db_path or DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA journal_mode = WAL;")
    conn.execute("PRAGMA busy_timeout = 5000;")
    return conn


@dataclass
class SupplyGraphCache:
    """單次 SQLite 載入之圖譜與企業財報記憶體快取 (消除 Systemic Risk N+1 查詢)"""
    node_ids: List[str]
    id_to_idx: Dict[str, int]
    nodes_data: Dict[str, Dict[str, Any]]
    edges: List[Dict[str, Any]]


@dataclass
class ParsedEdge:
    edge_id: Optional[int]
    src_idx: int
    tgt_idx: int
    src_id: str
    tgt_id: str
    relation_type: str
    flow_channel: str
    dependency_weight: float
    supplier_elasticity: float
    is_single_source: bool
    buyer_dio: float
    lead_time_days: int
    hop_lag_days: float
    subsector_key: str
    base_tau_no_lag: float


@dataclass
class TransmissionContext:
    """預建構之稀疏傳導矩陣、拓撲結構、範數指標與快速 Ghosh 乘數快取"""
    t_mat: sparse.csr_matrix
    adj_out: Dict[int, List[Tuple[int, float, int]]]
    incoming_by_target: Dict[int, List[ParsedEdge]]
    outgoing_parsed: Dict[int, List[ParsedEdge]]
    target_comp_meta: Dict[int, Dict[str, Tuple[float, int]]]
    spectral_radius: float
    matrix_l1_norm: float
    matrix_linf_norm: float
    is_dag: bool
    is_ghosh_convergent: bool
    ghosh_raw_multipliers: Optional[np.ndarray]
    ghosh_normalized_multipliers: np.ndarray
    duration_days: int


def load_supply_graph(db_path: Optional[Path] = None) -> SupplyGraphCache:
    conn = get_db_connection(db_path)
    try:
        cursor = conn.cursor()

        cursor.execute(
            """
            SELECT
                n.node_id, n.node_type, n.name_zh, n.name_en, n.layer_id,
                n.subsector_id, n.company_id, n.elasticity_score, n.global_market_share_pct, n.metadata,
                c.ticker, c.exchange, c.headquarters_country,
                c.market_cap_usd_bil, c.annual_revenue_usd_bil,
                c.gross_margin_pct, c.operating_margin_pct, c.rd_intensity_pct,
                c.inventory_days, c.capex_intensity_pct, c.da_intensity_pct,
                c.segment_gross_margin_pct, c.segment_operating_margin_pct,
                c.through_the_cycle_gm_pct, c.through_the_cycle_om_pct, c.ttm_basis,
                c.moat_tier, c.moat_type, c.geopolitical_status, c.geopolitical_note,
                c.capex_cyclicality, c.high_concentration_customer_json,
                c.entity_scope, c.segment_revenue_ratio,
                c.data_source, c.fiscal_period, c.fetched_at, c.source_note, c.is_idm
            FROM nodes n
            LEFT JOIN companies c ON n.company_id = c.company_id
            ORDER BY n.layer_id ASC, n.node_id ASC
            """
        )

        nodes_data: Dict[str, Dict[str, Any]] = {}
        node_ids: List[str] = []
        for row in cursor.fetchall():
            d = dict(row)
            meta = d.get("metadata")
            if isinstance(meta, str):
                try:
                    d["metadata"] = json.loads(meta)
                except Exception:
                    d["metadata"] = {}
            elif meta is None:
                d["metadata"] = {}

            hcc_raw = d.get("high_concentration_customer_json")
            if isinstance(hcc_raw, str):
                try:
                    d["high_concentration_customer"] = json.loads(hcc_raw)
                except Exception:
                    d["high_concentration_customer"] = None
            else:
                d["high_concentration_customer"] = None

            nid = d["node_id"]
            nodes_data[nid] = d
            node_ids.append(nid)

        cursor.execute(
            """
            SELECT edge_id, source_node_id, target_node_id, relation_type,
                   dependency_weight, lead_time_days, flow_channel,
                   supplier_revenue_share_pct, revenue_exposure_pct, is_single_source
            FROM edges
            ORDER BY edge_id ASC
            """
        )
        edges = [dict(row) for row in cursor.fetchall()]
    finally:
        conn.close()

    id_to_idx = {nid: idx for idx, nid in enumerate(node_ids)}
    return SupplyGraphCache(
        node_ids=node_ids,
        id_to_idx=id_to_idx,
        nodes_data=nodes_data,
        edges=edges,
    )


def compute_edge_channel_params(
    buyer_dio: float,
    lead_time_days: int,
    flow_channel: str = "COMPONENT_BOM",
    is_single_source: bool = False,
) -> Tuple[float, float, float]:
    """
    依實體與會計傳導通道回傳 (buffer_days, precautionary_alpha, hop_lag_days)：
    - CONSUMABLE_OPEX: 晶圓廠原物料庫存 (0.30*DIO, 上限 35d) + 固定實體運輸在途 (7d)，與製造交期解耦，耗盡即停產
    - COMPONENT_BOM:   實體零組件庫存緩衝 (上限 38d) + 固定物理空海運在途 (10d)；
                       長交期專屬單源次系統 (如 EUV 鏡組/雷射) 採平滑遞減 DIO 權重 0.30/(1+(L/360)^2)，
                       徹底消除交期符號反轉與階躍不連續 (保證 d(tau)/d(lead_time) >= 0)
    - CAPEX_EQUIPMENT: 既裝機台備品與維運韌性緩衝 (18~43d)，完全解耦 540~720 天新機交期
    - RND_IP_LICENSE:  已流片 (tape-out) 在產光罩緩衝 40d，不誤套軟體企業 DIO=0
    - CAPEX_INFRA:     雲端資料中心既有機群緩衝 35d，徹底修正 META(DIO=0)/MSFT(DIO=4.8) 瞬時滿格膨脹
    """
    dio = max(float(buyer_dio), 0.0)
    lt = max(float(lead_time_days), 0.0)
    ch = flow_channel if flow_channel in VALID_FLOW_CHANNELS else "COMPONENT_BOM"

    if ch == "CONSUMABLE_OPEX":
        buf = min(0.30 * dio, 35.0) + min(lt, 7.0)
        alpha = 0.18
        hop_lag = min(0.25 * buf, 10.0)
    elif ch == "CAPEX_EQUIPMENT":
        # 既裝機台備品與預防性維運緩衝 (18~43d)，完全解耦 540~720 天新機交期
        buf = min(0.25 * dio, 25.0) + 18.0
        alpha = 0.16
        hop_lag = min(0.30 * buf, 14.0)
    elif ch == "RND_IP_LICENSE":
        buf = 40.0
        alpha = 0.20
        hop_lag = 15.0
    elif ch == "CAPEX_INFRA":
        buf = 35.0
        alpha = 0.20
        hop_lag = 20.0
    else:  # COMPONENT_BOM
        transit = min(lt, 10.0)
        if is_single_source:
            # 專屬單源次系統隨製造交期愈長，現貨安全庫存比例平滑遞減 (無階躍斷層，且對所有實體交期 L>=10d 嚴格滿足 d(tau)/d(lt) >= 0)
            dio_coeff = 0.30 / (1.0 + (lt / 360.0) ** 2)
            buf = min(dio_coeff * dio, 38.0) + transit
            hop_lag = min(0.28 * buf, 14.0)
        else:
            # 實體可用緩衝 = 30% DIO (剔除在製 WIP 與多 SKU 專用庫存，上限 38d) + 物理空海運在途 (上限 10d，L=0 保留零緩衝邊界)
            buf = min(0.30 * dio, 38.0) + transit
            hop_lag = min(0.32 * buf, 16.0)
        alpha = 0.25

    return buf, alpha, hop_lag


def compute_edge_transmission(
    dependency_weight: float,
    supplier_elasticity: float,
    is_single_source: bool,
    duration_days: int,
    buyer_dio: float,
    lead_time_days: int,
    flow_channel: str = "COMPONENT_BOM",
    upstream_lag_days: float = 0.0,
) -> Tuple[float, float]:
    """
    計算嚴格有界之單邊有效傳導係數 tau_ij in [0, 1] 與物理存貨耗盡係數 phi in [0, 1]：
      1. 切換剛性 (無 0.40 人為下限，且長交期增加認證鎖定剛性，修正原符號反轉)：
         rigidity = 1.0  if is_single_source  else  clip(1.0 - elas / (1.0 + lt / 180.0), 0.05, 1.0)
      2. 有效受衝擊視窗 T_eff = max(T_shock - upstream_lag_days, 0)
      3. 物理超額期間耗盡積分 (Excess-Duration Physical Depletion)：
         phi = channel_cap(T_eff) * (alpha * min(T_eff, B) / T + max(T_eff - B, 0) / T)
      4. tau_ij = clip(dependency_weight * rigidity * phi, 0.0, 1.0)
    保證：對任意輸入，tau_ij, phi 嚴格落在 [0, 1] 且隨 duration_days 單調非遞減。
    """
    dep = float(np.clip(dependency_weight, 0.0, 1.0))
    elas = float(np.clip(supplier_elasticity, 0.0, 1.0))
    lt = max(float(lead_time_days), 0.0)
    t_total = max(float(duration_days), 1.0)
    t_eff = max(t_total - max(float(upstream_lag_days), 0.0), 0.0)

    if dep <= 0.0 or t_eff <= 0.0:
        return 0.0, 0.0

    if is_single_source:
        rigidity = 1.0
    else:
        lt_lockin = 1.0 / (1.0 + lt / 180.0)
        rigidity = float(np.clip(1.0 - elas * lt_lockin, 0.05, 1.0))

    ch = flow_channel if flow_channel in VALID_FLOW_CHANNELS else "COMPONENT_BOM"
    buf, alpha, _ = compute_edge_channel_params(
        buyer_dio=buyer_dio,
        lead_time_days=int(lt),
        flow_channel=ch,
        is_single_source=is_single_source,
    )

    if ch == "CAPEX_EQUIPMENT":
        # 既裝機台短期可藉既有產線與備品運轉，衝擊由備品耗損與擴產停滯隨期間擴大 (90d ~54%, 180d ~66%, 365d 90%)
        channel_cap = min(0.42 + 0.48 * (t_eff / 365.0), 0.90)
    elif ch == "RND_IP_LICENSE":
        channel_cap = min(0.45 + 0.45 * (t_eff / 365.0), 0.90)
    elif ch == "CAPEX_INFRA":
        channel_cap = min(0.35 + 0.30 * (t_eff / 365.0), 0.65)
    else:
        channel_cap = 1.0

    f_draw = min(t_eff, buf) / t_total
    f_dry = max(t_eff - buf, 0.0) / t_total
    phi = float(np.clip(channel_cap * (alpha * f_draw + f_dry), 0.0, 1.0))
    tau = float(np.clip(dep * rigidity * phi, 0.0, 1.0))
    return tau, phi


def _kahn_topological_order(n: int, adj_out: Dict[int, List[Tuple[int, float, int]]]) -> Optional[List[int]]:
    """O(V+E) Kahn 拓撲排序：若回傳長度 == n 則為嚴格 DAG (rho(T) == 0.0)，否則含環。"""
    indeg = [0] * n
    for u, nbrs in adj_out.items():
        for v, _, _ in nbrs:
            indeg[v] += 1
    q = deque(i for i in range(n) if indeg[i] == 0)
    order: List[int] = []
    while q:
        u = q.popleft()
        order.append(u)
        for v, _, _ in adj_out.get(u, []):
            indeg[v] -= 1
            if indeg[v] == 0:
                q.append(v)
    return order if len(order) == n else None


def _compute_ghosh_column_sums(
    t_mat: sparse.csr_matrix,
    topo_order: Optional[List[int]],
    is_convergent: bool,
) -> Optional[np.ndarray]:
    """
    單次 O(V+E) (DAG 逆拓撲 DP) 或單次稀疏 spsolve 求解全體節點之 Ghosh 乘數向量 m = 1^T (I - T)^{-1}，
    徹底消除原本在 101 節點迴圈內重複呼叫 O(n^3) 稠密 np.linalg.solve 之 O(n^4) 瓶頸。
    """
    n = t_mat.shape[0]
    if n == 0:
        return np.zeros(0, dtype=np.float64)
    if t_mat.nnz == 0:
        return np.ones(n, dtype=np.float64)

    if topo_order is not None:
        # m_i = 1 + sum_j T[j, i] * m_j (在 CSC 欄壓縮格式上單趟逆拓撲精確求解)
        t_csc = t_mat.tocsc()
        m = np.ones(n, dtype=np.float64)
        for u in reversed(topo_order):
            start, end = t_csc.indptr[u], t_csc.indptr[u + 1]
            if start < end:
                rows = t_csc.indices[start:end]
                vals = t_csc.data[start:end]
                m[u] = 1.0 + float(np.dot(vals, m[rows]))
        return m

    if not is_convergent:
        return None

    try:
        eye_sp = sparse.eye(n, format="csc", dtype=np.float64)
        lhs = (eye_sp - t_mat.T.tocsc()).tocsc()
        m = spsolve(lhs, np.ones(n, dtype=np.float64))
        return np.asarray(m, dtype=np.float64)
    except Exception:
        return None


def build_transmission_context(
    graph: SupplyGraphCache,
    duration_days: int,
) -> TransmissionContext:
    """
    單次建構全圖稀疏傳導矩陣 T、通道解析邊表、矩陣範數 (L1/Linf)、譜半徑與快速 Ghosh 乘數向量。
    """
    n = len(graph.node_ids)
    # 處理同對節點間若有多條邊，採嚴格共單調 max(tau) 而非無效獨立聯集
    pair_best_tau: Dict[Tuple[int, int], float] = {}
    pair_min_lt: Dict[Tuple[int, int], int] = {}
    incoming_by_target: Dict[int, List[ParsedEdge]] = {}
    outgoing_parsed: Dict[int, List[ParsedEdge]] = {}

    for e in graph.edges:
        rel = e.get("relation_type")
        if rel not in PROPAGATION_RELATION_TYPES:
            continue
        src_id = e["source_node_id"]
        tgt_id = e["target_node_id"]
        if src_id not in graph.id_to_idx or tgt_id not in graph.id_to_idx:
            continue
        if src_id == tgt_id:
            continue

        src_node = graph.nodes_data[src_id]
        tgt_node = graph.nodes_data[tgt_id]

        dep_w = float(e["dependency_weight"] if e["dependency_weight"] is not None else 0.5)
        sup_elas = float(src_node["elasticity_score"] if src_node.get("elasticity_score") is not None else 0.3)
        is_single = bool(e.get("is_single_source"))
        buyer_dio = float(tgt_node["inventory_days"] if tgt_node.get("inventory_days") is not None else 60.0)
        lt = int(e["lead_time_days"] if e["lead_time_days"] is not None else 30)
        flow_ch = str(e.get("flow_channel") or "COMPONENT_BOM")
        if flow_ch not in VALID_FLOW_CHANNELS:
            flow_ch = "COMPONENT_BOM"

        tau0, _ = compute_edge_transmission(
            dependency_weight=dep_w,
            supplier_elasticity=sup_elas,
            is_single_source=is_single,
            duration_days=duration_days,
            buyer_dio=buyer_dio,
            lead_time_days=lt,
            flow_channel=flow_ch,
            upstream_lag_days=0.0,
        )
        _, _, hop_lag = compute_edge_channel_params(
            buyer_dio=buyer_dio,
            lead_time_days=lt,
            flow_channel=flow_ch,
            is_single_source=is_single,
        )

        s_idx = graph.id_to_idx[src_id]
        t_idx = graph.id_to_idx[tgt_id]
        sub_id = src_node.get("subsector_id")
        sub_key = f"SUB_{sub_id}" if sub_id is not None else f"NODE_{src_id}"

        parsed = ParsedEdge(
            edge_id=e.get("edge_id"),
            src_idx=s_idx,
            tgt_idx=t_idx,
            src_id=src_id,
            tgt_id=tgt_id,
            relation_type=rel,
            flow_channel=flow_ch,
            dependency_weight=dep_w,
            supplier_elasticity=sup_elas,
            is_single_source=is_single,
            buyer_dio=buyer_dio,
            lead_time_days=lt,
            hop_lag_days=hop_lag,
            subsector_key=sub_key,
            base_tau_no_lag=tau0,
        )
        incoming_by_target.setdefault(t_idx, []).append(parsed)
        outgoing_parsed.setdefault(s_idx, []).append(parsed)

        if tau0 <= 0.0:
            continue
        key = (t_idx, s_idx)
        if tau0 > pair_best_tau.get(key, -1.0):
            pair_best_tau[key] = tau0
        pair_min_lt[key] = min(pair_min_lt.get(key, lt), lt)

    rows: List[int] = []
    cols: List[int] = []
    vals: List[float] = []
    adj_out: Dict[int, List[Tuple[int, float, int]]] = {}

    for (t_idx, s_idx), tau in pair_best_tau.items():
        if tau <= 0.0:
            continue
        rows.append(t_idx)
        cols.append(s_idx)
        vals.append(tau)
        adj_out.setdefault(s_idx, []).append((t_idx, tau, pair_min_lt[(t_idx, s_idx)]))

    t_mat = sparse.csr_matrix(
        (np.array(vals, dtype=np.float64), (np.array(rows, dtype=np.int32), np.array(cols, dtype=np.int32))),
        shape=(n, n),
        dtype=np.float64,
    )

    # 矩陣 L1 範數 (最大欄和：單一供應商直接向外擴散強度) 與 Linf 範數 (最大列和：單一買方直接入度依賴強度)
    if t_mat.nnz == 0:
        matrix_l1_norm = 0.0
        matrix_linf_norm = 0.0
    else:
        col_sums = np.asarray(t_mat.sum(axis=0)).ravel()
        row_sums = np.asarray(t_mat.sum(axis=1)).ravel()
        matrix_l1_norm = float(np.max(col_sums)) if col_sums.size else 0.0
        matrix_linf_norm = float(np.max(row_sums)) if row_sums.size else 0.0

    # 快速 DAG 檢測：嚴格 DAG 譜半徑精確為 0.0，無須執行稠密特徵值分解
    topo_order = _kahn_topological_order(n, adj_out)
    is_dag = topo_order is not None

    if t_mat.nnz == 0 or is_dag:
        spectral_radius = 0.0
    elif n <= 500:
        eigvals = np.linalg.eigvals(t_mat.toarray())
        spectral_radius = float(np.max(np.abs(eigvals))) if eigvals.size else 0.0
    else:
        try:
            eigvals = sparse.linalg.eigs(t_mat, k=1, which="LM", return_eigenvectors=False)
            spectral_radius = float(np.max(np.abs(eigvals)))
        except Exception:
            spectral_radius = 0.0

    is_ghosh_convergent = bool(spectral_radius < 0.999)
    ghosh_raw_multipliers = _compute_ghosh_column_sums(t_mat, topo_order, is_ghosh_convergent)

    # 欄正規化次隨機 Ghosh 矩陣 T_norm (每欄和 <= 1.0，使乘數在 DAG 上亦具穩定正規化經濟意義)
    if t_mat.nnz == 0:
        ghosh_norm = np.ones(n, dtype=np.float64)
    else:
        col_sums = np.asarray(t_mat.sum(axis=0)).ravel()
        scale = np.where(col_sums > 1.0, 1.0 / np.maximum(col_sums, 1e-12), 1.0)
        t_norm = t_mat @ sparse.diags(scale, format="csc")
        if is_dag:
            res_norm = _compute_ghosh_column_sums(t_norm.tocsr(), topo_order, True)
        else:
            # 對有環圖施以輕微阻尼 (0.999)，使 ||0.999 * T_norm||_1 <= 0.999 < 1，數學保證收斂
            t_norm_damped = (t_norm * 0.999).tocsr()
            res_norm = _compute_ghosh_column_sums(t_norm_damped, None, True)
        ghosh_norm = res_norm if res_norm is not None else np.ones(n, dtype=np.float64)

    # 預分組每個目標節點於各 MECE 次產業之「非單一獨家競爭供應商」總權重 W_comp 與成員數：
    # 單次預計算於 TransmissionContext 內，消除 calculate_systemic_risk_index 101 次重複建表
    target_comp_meta: Dict[int, Dict[str, Tuple[float, int]]] = {}
    for tgt_idx, in_edges in incoming_by_target.items():
        sub_comp_dep: Dict[str, Dict[int, float]] = {}
        for pe in in_edges:
            if pe.is_single_source or pe.dependency_weight <= 0.0:
                continue
            dmap = sub_comp_dep.setdefault(pe.subsector_key, {})
            if pe.dependency_weight > dmap.get(pe.src_idx, -1.0):
                dmap[pe.src_idx] = pe.dependency_weight
        target_comp_meta[tgt_idx] = {
            sub_k: (sum(dmap.values()), len(dmap))
            for sub_k, dmap in sub_comp_dep.items()
        }

    return TransmissionContext(
        t_mat=t_mat,
        adj_out=adj_out,
        incoming_by_target=incoming_by_target,
        outgoing_parsed=outgoing_parsed,
        target_comp_meta=target_comp_meta,
        spectral_radius=round(spectral_radius, 6),
        matrix_l1_norm=round(matrix_l1_norm, 4),
        matrix_linf_norm=round(matrix_linf_norm, 4),
        is_dag=is_dag,
        is_ghosh_convergent=is_ghosh_convergent,
        ghosh_raw_multipliers=ghosh_raw_multipliers,
        ghosh_normalized_multipliers=ghosh_norm,
        duration_days=duration_days,
    )


def build_transmission_matrix(
    graph: SupplyGraphCache,
    duration_days: int,
) -> Tuple[sparse.csr_matrix, Dict[int, List[Tuple[int, float, int]]], float]:
    """
    向下相容介面：建構 scipy.sparse 有界傳導矩陣 T 並回傳 (t_mat, adj_out, spectral_radius)。
    """
    ctx = build_transmission_context(graph, duration_days=duration_days)
    return ctx.t_mat, ctx.adj_out, ctx.spectral_radius


def _resolve_effective_margins(nd: Dict[str, Any], margin_basis: str) -> Tuple[float, float]:
    """
    依 entity_scope 與 margin_basis ('ttm' | 'through_the_cycle') 解析無偏毛利率與營業利益率：
    - BUSINESS_UNIT 優先採用年報佐證之部門毛利率/營益率覆寫 (如 Samsung Foundry -4% OM, AWS 35.4% OM)
    - through_the_cycle 基準改採 3Y-4Y 年度面板跨景氣週期平均利潤率 (部門節點則以母公司週期係數溫和調整)
    """
    base_gm = float(nd["gross_margin_pct"] if nd.get("gross_margin_pct") is not None else 0.0)
    base_om = float(nd["operating_margin_pct"] if nd.get("operating_margin_pct") is not None else 0.0)
    seg_gm = nd.get("segment_gross_margin_pct")
    seg_om = nd.get("segment_operating_margin_pct")
    ttc_gm = nd.get("through_the_cycle_gm_pct")
    ttc_om = nd.get("through_the_cycle_om_pct")

    if margin_basis == "through_the_cycle":
        if seg_gm is not None:
            if ttc_gm is not None and base_gm > 1.0:
                ratio_gm = float(np.clip(float(ttc_gm) / base_gm, 0.70, 1.30))
                eff_gm = float(seg_gm) * ratio_gm
            else:
                eff_gm = float(seg_gm)
        else:
            eff_gm = float(ttc_gm) if ttc_gm is not None else base_gm

        if seg_om is not None:
            # 虧損部門 (如 Samsung Foundry) 維持部門真實結構，不套用集團記憶體高點週期比
            if float(seg_om) <= 0.0:
                eff_om = float(seg_om)
            elif ttc_om is not None and base_om > 1.0:
                ratio_om = float(np.clip(float(ttc_om) / base_om, 0.70, 1.30))
                eff_om = float(seg_om) * ratio_om
            else:
                eff_om = float(seg_om)
        else:
            eff_om = float(ttc_om) if ttc_om is not None else base_om
        return eff_gm, eff_om

    # Default: 'ttm' (4Q GAAP TTM + verified BUSINESS_UNIT segment overrides)
    eff_gm = float(seg_gm) if seg_gm is not None else base_gm
    eff_om = float(seg_om) if seg_om is not None else base_om
    return eff_gm, eff_om


def _log_simulation_to_db(result: Dict[str, Any], db_path: Optional[Path] = None) -> None:
    """將單次模擬結果寫入 shock_simulation_logs 資料表以確保可稽核性"""
    conn: Optional[sqlite3.Connection] = None
    try:
        conn = get_db_connection(db_path)
        cursor = conn.cursor()
        breakdown = [
            {
                "node_id": item["node_id"],
                "severity_pct": item["severity_pct"],
                "depth": item["depth"],
                "revenue_at_risk_bil": item["revenue_at_risk_bil"],
                "value_added_loss_bil": item["value_added_loss_bil"],
                "operating_profit_loss_bil": item["operating_profit_loss_bil"],
            }
            for item in result["affected_nodes"]
        ]
        cursor.execute(
            """
            INSERT INTO shock_simulation_logs (
                shock_trigger_node,
                shock_magnitude_pct,
                duration_days,
                propagation_depth,
                total_estimated_impact_usd_bil,
                total_operating_profit_loss_usd_bil,
                result_breakdown
            )
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                result["trigger_node"]["node_id"],
                result["shock_magnitude_pct"],
                result["duration_days"],
                result["max_propagation_depth"],
                result["total_value_added_loss_bil"],
                result["total_operating_profit_loss_bil"],
                json.dumps(breakdown, ensure_ascii=False),
            ),
        )
        conn.commit()
    except Exception as exc:
        logger.warning("Failed to persist shock_simulation_logs entry: %s", exc)
    finally:
        if conn is not None:
            conn.close()


@dataclass(frozen=True)
class WaveState:
    """波前傳導之非支配 Pareto 狀態：(累積時滯 lag, 有效受損 sev, 路徑深度, 瓶頸路徑, 累積交期, 主導邊 ID)"""
    lag: float
    sev: float
    depth: int
    path: Tuple[str, ...]
    cum_lt: int
    bottleneck_edge_id: Optional[int]


def _prune_pareto_frontier(states: List[WaveState], max_points: int = 10) -> List[WaveState]:
    """
    保留 (lag, sev) 非支配 Pareto 前緣：
    若狀態 A 滿足 lag_A <= lag_B 且 sev_A >= sev_B，則 A 嚴格支配 B (對任意下游邊皆能產生 >= 受損幅度)。
    排序決定性：(lag ASC, -sev ASC, depth ASC, path ASC)。
    """
    valid = [st for st in states if st.sev > 1e-12]
    if not valid:
        return []
    valid.sort(key=lambda st: (round(st.lag, 6), -st.sev, st.depth, st.path))

    frontier: List[WaveState] = []
    for st in valid:
        if not frontier or st.sev > frontier[-1].sev + 1e-9:
            frontier.append(st)

    if len(frontier) <= max_points:
        return frontier

    # 若人工極端稠密圖產生過多 Pareto 點，保留最快時滯端點、最大受損端點與最大受損躍升之中間點
    middle = frontier[1:-1]
    scored = sorted(
        range(len(middle)),
        key=lambda i: middle[i].sev - (frontier[i].sev),
        reverse=True,
    )
    keep_idx = sorted(scored[: max_points - 2])
    return [frontier[0]] + [middle[i] for i in keep_idx] + [frontier[-1]]


def _frontiers_close(a: List[WaveState], b: List[WaveState]) -> bool:
    if len(a) != len(b):
        return False
    for sa, sb in zip(a, b):
        if abs(sa.sev - sb.sev) > 1e-8 or abs(sa.lag - sb.lag) > 1e-6 or sa.depth != sb.depth:
            return False
    return True


def _build_trigger_node_summary(
    nd: Dict[str, Any],
    eff_gm_pct: float,
    eff_om_pct: float,
) -> Dict[str, Any]:
    """正規化衝擊源節點摘要結構，避免將內部 SQLite 原始欄位 (如 *_json) 洩漏至 API 回應。"""
    meta = nd.get("metadata") or {}
    mcap = nd.get("market_cap_usd_bil")
    if mcap is None:
        mcap = meta.get("market_cap_bil")
    return {
        "node_id": nd["node_id"],
        "node_type": nd.get("node_type", "COMPANY"),
        "name_zh": nd["name_zh"],
        "name_en": nd["name_en"],
        "short_en": meta.get("short_en", ""),
        "layer_id": nd["layer_id"],
        "subsector_id": nd.get("subsector_id"),
        "ticker": nd.get("ticker") or meta.get("ticker"),
        "headquarters_country": nd.get("headquarters_country") or meta.get("country"),
        "entity_scope": nd.get("entity_scope") or "CONSOLIDATED",
        "segment_revenue_ratio": float(
            nd["segment_revenue_ratio"] if nd.get("segment_revenue_ratio") is not None else 1.0
        ),
        "elasticity_score": nd.get("elasticity_score"),
        "global_market_share_pct": nd.get("global_market_share_pct"),
        "annual_revenue_usd_bil": nd.get("annual_revenue_usd_bil"),
        "market_cap_usd_bil": mcap,
        "gross_margin_pct": round(eff_gm_pct, 2),
        "operating_margin_pct": round(eff_om_pct, 2),
        "inventory_days": nd.get("inventory_days"),
        "is_idm": bool(nd.get("is_idm")),
        "metadata": meta,
    }


def simulate_supply_shock(
    trigger_node_id: str,
    shock_magnitude_pct: float,
    max_depth: int = 5,
    duration_days: int = 90,
    margin_basis: str = "ttm",
    graph: Optional[SupplyGraphCache] = None,
    t_matrix_bundle: Optional[
        Union[TransmissionContext, Tuple[sparse.csr_matrix, Dict[int, List[Tuple[int, float, int]]], float]]
    ] = None,
    log_to_db: bool = True,
    db_path: Optional[Path] = None,
) -> Dict[str, Any]:
    """
    執行單點外生斷鏈衝擊傳導模擬 (Comonotonic Bottleneck + Within-Subsector CES + Channel-Aware DIO + Own/Spillover VAaR)
    :param trigger_node_id: 外生衝擊源節點 ID (e.g. 'COMP_TSMC')
    :param shock_magnitude_pct: 產能中斷幅度 (0.0 ~ 100.0)
    :param max_depth: 最大傳導階數 (預設 5 階，精確限制路徑長度 <= max_depth)
    :param duration_days: 斷鏈持續天數 T_shock (預設 90 天，支援 1 ~ 365)
    :param margin_basis: 'ttm' (4Q GAAP TTM + 部門覆寫) 或 'through_the_cycle' (3Y-4Y 跨景氣週期平均利潤率)
    :param graph: 可選之預載圖譜快取 (供 Systemic Risk 批次計算複用)
    :param t_matrix_bundle: 可選之預先建構 TransmissionContext (亦向下相容舊 3-tuple)
    :param log_to_db: 是否將結果寫入 shock_simulation_logs (預設 True)
    """
    if graph is None:
        graph = load_supply_graph(db_path)

    if trigger_node_id not in graph.id_to_idx:
        raise ValueError(f"節點不存在: {trigger_node_id}")

    if margin_basis not in ("ttm", "through_the_cycle"):
        raise ValueError(f"不支援之 margin_basis: {margin_basis} (僅允許 'ttm' 或 'through_the_cycle')")

    max_depth = max(0, int(max_depth))
    duration_days = max(1, min(int(duration_days), 365))
    shock_pct_clamped = float(np.clip(shock_magnitude_pct, 0.0, 100.0))
    s0 = shock_pct_clamped / 100.0

    if isinstance(t_matrix_bundle, TransmissionContext) and t_matrix_bundle.duration_days == duration_days:
        ctx = t_matrix_bundle
    else:
        ctx = build_transmission_context(graph, duration_days=duration_days)

    n = len(graph.node_ids)
    trigger_idx = graph.id_to_idx[trigger_node_id]

    # 1. 使用 TransmissionContext 預分組之同次產業競爭供應商總權重 W_comp 與成員數
    #    (嚴格分離 is_single_source 獨家瓶頸與多源競爭供應商之份額加權 CES)
    target_comp_meta = ctx.target_comp_meta

    # 2. 嚴格雙緩衝 (Double-Buffered) Pareto 時滯-受損波前傳導 (精確遵守 max_depth)：
    #    - 每一階 step 僅讀取 step-1 之 frontier，絕不原地覆寫造成 depth > max_depth 溢位
    #    - 僅鬆弛前一步實際更新之活躍上游節點所連出之候選目標 (active-frontier pruning)，結果 100% 數學等價
    #    - 以 (lag, sev) Pareto 前緣傳導：零權重邊與極弱捷徑絕不污染主瓶頸路徑之物理時滯，
    #      同時對任意圖拓撲與斷鏈天數 T_shock 嚴格保證單調性 (T1 < T2 => sev(T1) <= sev(T2))
    #    - 跨次產業：嚴格 Fréchet-Hoeffding 單源共單調瓶頸 max_g(s_{j,g})
    #    - 同 MECE 次產業多競爭供應商：於每一抵達時滯 L 進行份額加權 CES 合成
    frontier: List[List[WaveState]] = [[] for _ in range(n)]
    changed_sources = set()
    if s0 > 0.0:
        frontier[trigger_idx] = [
            WaveState(
                lag=0.0,
                sev=s0,
                depth=0,
                path=(trigger_node_id,),
                cum_lt=0,
                bottleneck_edge_id=None,
            )
        ]
        changed_sources.add(trigger_idx)

    # 紀錄在 <= max_depth 傳導波前中實際傳導有效衝擊 (>= 0.5%) 之邊
    active_edge_records: List[Tuple[int, int, int]] = []
    dur_f = float(duration_days)

    for _step in range(1, max_depth + 1):
        if s0 <= 0.0 or not changed_sources:
            break

        candidate_targets_set = set()
        for src_u in changed_sources:
            for pe_out in ctx.outgoing_parsed.get(src_u, ()):
                if pe_out.dependency_weight > 0.0 and pe_out.tgt_idx != trigger_idx:
                    candidate_targets_set.add(pe_out.tgt_idx)

        if not candidate_targets_set:
            break

        next_frontier: List[List[WaveState]] = list(frontier)
        next_changed_sources = set()

        for tgt_idx in sorted(candidate_targets_set):
            in_edges = ctx.incoming_by_target.get(tgt_idx)
            if not in_edges:
                continue

            tgt_id = graph.node_ids[tgt_idx]
            candidates: List[WaveState] = list(frontier[tgt_idx])
            # comp_by_sub[sub_k][src_idx] = list of (out_lag, contrib, raw_imp, parent_state, pe)
            comp_by_sub: Dict[str, Dict[int, List[Tuple[float, float, float, WaveState, ParsedEdge]]]] = {}
            sub_comp_info = target_comp_meta.get(tgt_idx, {})

            for pe in in_edges:
                if pe.dependency_weight <= 0.0:
                    continue
                parent_states = frontier[pe.src_idx]
                if not parent_states:
                    continue

                w_comp, num_comp = sub_comp_info.get(pe.subsector_key, (0.0, 0))
                is_competitive_ces = (not pe.is_single_source) and (num_comp >= 2)
                denom = max(w_comp, 1.0) if is_competitive_ces else 1.0

                for st in parent_states:
                    if st.depth >= max_depth or st.lag >= dur_f or st.sev <= 1e-12:
                        continue
                    if tgt_id in st.path:
                        continue

                    if st.lag <= 0.0:
                        tau_e = pe.base_tau_no_lag
                    else:
                        tau_e, _ = compute_edge_transmission(
                            dependency_weight=pe.dependency_weight,
                            supplier_elasticity=pe.supplier_elasticity,
                            is_single_source=pe.is_single_source,
                            duration_days=duration_days,
                            buyer_dio=pe.buyer_dio,
                            lead_time_days=pe.lead_time_days,
                            flow_channel=pe.flow_channel,
                            upstream_lag_days=st.lag,
                        )
                    if tau_e <= 0.0:
                        continue

                    raw_imp = min(st.sev * tau_e, st.sev, s0)
                    out_lag = st.lag + pe.hop_lag_days
                    effective_imp = raw_imp / denom if is_competitive_ces else raw_imp

                    if pe.edge_id is not None and effective_imp >= 0.005:
                        active_edge_records.append((pe.edge_id, pe.src_idx, tgt_idx))

                    if not is_competitive_ces:
                        candidates.append(
                            WaveState(
                                lag=out_lag,
                                sev=raw_imp,
                                depth=st.depth + 1,
                                path=st.path + (tgt_id,),
                                cum_lt=st.cum_lt + pe.lead_time_days,
                                bottleneck_edge_id=pe.edge_id,
                            )
                        )
                    else:
                        # 同次產業競爭供應商份額貢獻：(dep / max(W_comp, 1)) * s_u * (tau_e / dep) = raw_imp / denom
                        contrib = raw_imp / denom
                        comp_by_sub.setdefault(pe.subsector_key, {}).setdefault(pe.src_idx, []).append(
                            (out_lag, contrib, raw_imp, st, pe)
                        )

            # 合成同 MECE 次產業多競爭供應商之時滯-受損 Pareto 候選狀態
            for sub_k, src_map in comp_by_sub.items():
                cand_lags = sorted(
                    {round(entry[0], 6) for entries in src_map.values() for entry in entries}
                )
                for l_thresh in cand_lags:
                    weighted_sum = 0.0
                    max_up_s = 0.0
                    dom_choice: Optional[Tuple[float, float, float, WaveState, ParsedEdge]] = None
                    dom_key: Optional[Tuple[float, int, float, str]] = None

                    for entries in src_map.values():
                        eligible = [e for e in entries if round(e[0], 6) <= l_thresh]
                        if not eligible:
                            continue
                        best_e = min(
                            eligible,
                            key=lambda e: (-e[1], e[3].depth, e[0], e[4].src_id),
                        )
                        weighted_sum += best_e[1]
                        if best_e[3].sev > max_up_s:
                            max_up_s = best_e[3].sev
                        k_dom = (-best_e[1], best_e[3].depth, best_e[0], best_e[4].src_id)
                        if dom_key is None or k_dom < dom_key:
                            dom_key = k_dom
                            dom_choice = best_e

                    if dom_choice is None:
                        continue
                    group_sev = float(np.clip(min(weighted_sum, max_up_s, s0), 0.0, s0))
                    dom_st = dom_choice[3]
                    dom_pe = dom_choice[4]
                    candidates.append(
                        WaveState(
                            lag=l_thresh,
                            sev=group_sev,
                            depth=dom_st.depth + 1,
                            path=dom_st.path + (tgt_id,),
                            cum_lt=dom_st.cum_lt + dom_pe.lead_time_days,
                            bottleneck_edge_id=dom_pe.edge_id,
                        )
                    )

            pruned = _prune_pareto_frontier(candidates)
            if not _frontiers_close(pruned, frontier[tgt_idx]):
                next_changed_sources.add(tgt_idx)
            next_frontier[tgt_idx] = pruned

        frontier = next_frontier
        changed_sources = next_changed_sources
        if not changed_sources:
            break

    # 自各節點 Pareto 前緣讀出決定性最高衝擊狀態 (sev MAX > depth MIN > lag MIN > path ASC)
    s = np.zeros(n, dtype=np.float64)
    s[trigger_idx] = s0
    best_path: Dict[int, List[str]] = {trigger_idx: [trigger_node_id]}
    best_depth: Dict[int, int] = {trigger_idx: 0}
    best_cum_lt: Dict[int, int] = {trigger_idx: 0}
    best_cum_lag: Dict[int, float] = {trigger_idx: 0.0}
    bottleneck_edge_by_node: Dict[int, Optional[int]] = {}

    for idx in range(n):
        if idx == trigger_idx or not frontier[idx]:
            continue
        winner = min(
            frontier[idx],
            key=lambda st: (-st.sev, st.depth, round(st.lag, 6), st.path),
        )
        s[idx] = winner.sev
        best_path[idx] = list(winner.path)
        best_depth[idx] = winner.depth
        best_cum_lt[idx] = winner.cum_lt
        best_cum_lag[idx] = winner.lag
        bottleneck_edge_by_node[idx] = winner.bottleneck_edge_id

    # 3. 擷取實際傳導非零衝擊之因果邊清單 (active_propagation_edge_ids) 與主導瓶頸樹 (bottleneck_edge_ids)
    affected_idx_set = {
        idx for idx in range(n) if idx == trigger_idx or round(float(s[idx]) * 100.0, 2) >= 0.5
    }
    active_edge_ids_set = set()
    bottleneck_edge_ids_set = set()

    for idx in affected_idx_set:
        beid = bottleneck_edge_by_node.get(idx)
        if beid is not None:
            bottleneck_edge_ids_set.add(beid)
            active_edge_ids_set.add(beid)

    for eid, src_idx, tgt_idx in active_edge_records:
        if src_idx in affected_idx_set and tgt_idx in affected_idx_set:
            active_edge_ids_set.add(eid)

    active_propagation_edge_ids = sorted(active_edge_ids_set)
    bottleneck_edge_ids = sorted(bottleneck_edge_ids_set)

    # 4. Ghosh 乘數診斷 (O(1) 讀取預建構快取，零重複求解)
    ghosh_linear_multiplier: Optional[float] = (
        round(float(ctx.ghosh_raw_multipliers[trigger_idx]), 4)
        if ctx.ghosh_raw_multipliers is not None
        else None
    )
    ghosh_normalized_multiplier = round(float(ctx.ghosh_normalized_multipliers[trigger_idx]), 4)

    # 5. 彙整受衝擊節點並拆解 Own vs. Spillover VAaR / OPaR / Revenue at Risk
    affected_nodes: List[Dict[str, Any]] = []
    total_rev_risk_bil = 0.0
    own_rev_risk_bil = 0.0
    total_va_loss_bil = 0.0
    own_va_loss_bil = 0.0
    total_op_loss_bil = 0.0
    own_op_loss_bil = 0.0
    time_fraction = duration_days / 365.0

    for idx in range(n):
        sev_pct = round(float(s[idx]) * 100.0, 2)
        is_trigger = idx == trigger_idx
        if not is_trigger and sev_pct < 0.5:
            continue

        nid = graph.node_ids[idx]
        nd = graph.nodes_data[nid]
        meta = nd.get("metadata") or {}

        entity_scope = nd.get("entity_scope") or "CONSOLIDATED"
        seg_ratio = float(nd["segment_revenue_ratio"] if nd.get("segment_revenue_ratio") is not None else 1.0)
        ann_rev = float(nd["annual_revenue_usd_bil"] if nd.get("annual_revenue_usd_bil") is not None else 0.0)
        eff_gm_pct, eff_om_pct = _resolve_effective_margins(nd, margin_basis=margin_basis)
        dio = float(nd["inventory_days"] if nd.get("inventory_days") is not None else 0.0)
        mcap = float(
            nd["market_cap_usd_bil"]
            if nd.get("market_cap_usd_bil") is not None
            else (meta.get("market_cap_bil") or 0.0)
        )

        # 嚴格範疇隔離：INTERNAL_DIVISION (如 Apple Silicon / HiSilicon / Alphawave) 不重複計入附加價值損失
        if entity_scope == "INTERNAL_DIVISION" or seg_ratio <= 0.0:
            effective_seg_rev = 0.0
            rev_risk = 0.0
            va_loss = 0.0
            op_loss = 0.0
        else:
            effective_seg_rev = ann_rev * seg_ratio
            rev_risk = effective_seg_rev * time_fraction * float(s[idx])
            va_annual = effective_seg_rev * (max(eff_gm_pct, 0.0) / 100.0)
            op_annual = effective_seg_rev * (max(eff_om_pct, 0.0) / 100.0)
            va_loss = va_annual * time_fraction * float(s[idx])
            op_loss = op_annual * time_fraction * float(s[idx])

        total_rev_risk_bil += rev_risk
        total_va_loss_bil += va_loss
        total_op_loss_bil += op_loss
        if is_trigger:
            own_rev_risk_bil = rev_risk
            own_va_loss_bil = va_loss
            own_op_loss_bil = op_loss

        affected_nodes.append(
            {
                "node_id": nid,
                "name_zh": nd["name_zh"],
                "name_en": nd["name_en"],
                "short_en": meta.get("short_en", ""),
                "layer_id": nd["layer_id"],
                "severity_pct": sev_pct,
                "depth": best_depth.get(idx, 0),
                "cumulative_lead_time_days": best_cum_lt.get(idx, 0),
                "cumulative_lag_days": round(best_cum_lag.get(idx, 0.0), 1),
                "is_trigger": is_trigger,
                "path": best_path.get(idx, [trigger_node_id, nid]),
                "entity_scope": entity_scope,
                "segment_revenue_ratio": seg_ratio,
                "annual_revenue_usd_bil": round(ann_rev, 2),
                "effective_segment_revenue_bil": round(effective_seg_rev, 2),
                "gross_margin_pct": round(eff_gm_pct, 2),
                "operating_margin_pct": round(eff_om_pct, 2),
                "inventory_days": round(dio, 1),
                "market_cap_bil": round(mcap, 2),
                "revenue_at_risk_bil": round(rev_risk, 3),
                "value_added_loss_bil": round(va_loss, 3),
                "operating_profit_loss_bil": round(op_loss, 3),
                "est_value_loss_bil": round(va_loss, 3),  # Backward-compatible alias
                "metadata": meta,
            }
        )

    affected_nodes.sort(key=lambda x: (x["is_trigger"], x["severity_pct"], x["value_added_loss_bil"]), reverse=True)

    spillover_rev_risk_bil = max(total_rev_risk_bil - own_rev_risk_bil, 0.0)
    spillover_va_loss_bil = max(total_va_loss_bil - own_va_loss_bil, 0.0)
    spillover_op_loss_bil = max(total_op_loss_bil - own_op_loss_bil, 0.0)
    spillover_multiplier = (
        round(total_va_loss_bil / own_va_loss_bil, 4) if own_va_loss_bil > 1e-6 else None
    )

    # 各層級受衝擊統計
    layer_summary: Dict[int, Dict[str, Any]] = {}
    for item in affected_nodes:
        lid = item["layer_id"]
        if lid not in layer_summary:
            layer_summary[lid] = {
                "layer_id": lid,
                "count": 0,
                "avg_severity_pct": 0.0,
                "total_severity": 0.0,
                "revenue_at_risk_bil": 0.0,
                "value_added_loss_bil": 0.0,
            }
        layer_summary[lid]["count"] += 1
        layer_summary[lid]["total_severity"] += item["severity_pct"]
        layer_summary[lid]["revenue_at_risk_bil"] += item["revenue_at_risk_bil"]
        layer_summary[lid]["value_added_loss_bil"] += item["value_added_loss_bil"]

    for s_obj in layer_summary.values():
        total_sev = s_obj.pop("total_severity", 0.0)
        s_obj["avg_severity_pct"] = round(total_sev / s_obj["count"], 2)
        s_obj["revenue_at_risk_bil"] = round(s_obj["revenue_at_risk_bil"], 3)
        s_obj["value_added_loss_bil"] = round(s_obj["value_added_loss_bil"], 3)

    trigger_nd = graph.nodes_data[trigger_node_id]
    trig_eff_gm, trig_eff_om = _resolve_effective_margins(trigger_nd, margin_basis=margin_basis)

    result = {
        "trigger_node": _build_trigger_node_summary(trigger_nd, trig_eff_gm, trig_eff_om),
        "shock_magnitude_pct": shock_pct_clamped,
        "duration_days": duration_days,
        "margin_basis": margin_basis,
        "spectral_radius": ctx.spectral_radius,
        "matrix_l1_norm": ctx.matrix_l1_norm,
        "matrix_linf_norm": ctx.matrix_linf_norm,
        "is_ghosh_convergent": ctx.is_ghosh_convergent,
        "ghosh_linear_multiplier": ghosh_linear_multiplier,
        "ghosh_normalized_multiplier": ghosh_normalized_multiplier,
        "affected_count": len(affected_nodes),
        "total_revenue_at_risk_bil": round(total_rev_risk_bil, 2),
        "own_revenue_at_risk_bil": round(own_rev_risk_bil, 2),
        "spillover_revenue_at_risk_bil": round(spillover_rev_risk_bil, 2),
        "total_value_added_loss_bil": round(total_va_loss_bil, 2),
        "own_value_added_loss_bil": round(own_va_loss_bil, 2),
        "spillover_value_added_loss_bil": round(spillover_va_loss_bil, 2),
        "spillover_multiplier": spillover_multiplier,
        "total_operating_profit_loss_bil": round(total_op_loss_bil, 2),
        "own_operating_profit_loss_bil": round(own_op_loss_bil, 2),
        "spillover_operating_profit_loss_bil": round(spillover_op_loss_bil, 2),
        "total_estimated_value_loss_bil": round(total_va_loss_bil, 2),  # Backward-compatible field
        "max_propagation_depth": max(x["depth"] for x in affected_nodes),
        "active_propagation_edge_ids": active_propagation_edge_ids,
        "bottleneck_edge_ids": bottleneck_edge_ids,
        "layer_summary": sorted(layer_summary.values(), key=lambda x: x["layer_id"]),
        "affected_nodes": affected_nodes,
    }

    if log_to_db:
        _log_simulation_to_db(result, db_path=db_path)

    return result


def calculate_systemic_risk_index(
    shock_magnitude_pct: float = 50.0,
    duration_days: int = 90,
    max_depth: int = 5,
    margin_basis: str = "ttm",
    db_path: Optional[Path] = None,
) -> List[Dict[str, Any]]:
    """
    計算全網所有節點之「系統性風險脆弱度排行」(Systemic Risk Ranking)
    - 單次載入 SQLite 圖譜與稀疏傳導上下文 (O(1) DB + O(V+E) Ghosh 預計算)
    - 嚴格拆解自有損失 (Own VAaR) 與下游外溢損失 (Spillover VAaR)，預設依 spillover_value_added_loss_bil 降冪排序，
      使 $0 外溢之 L8 終端匯點不再憑藉自身體量混居瓶頸榜中段。
    """
    graph = load_supply_graph(db_path)
    ctx = build_transmission_context(graph, duration_days=duration_days)

    risk_rankings: List[Dict[str, Any]] = []
    for nid in graph.node_ids:
        nd = graph.nodes_data[nid]
        meta = nd.get("metadata") or {}
        res = simulate_supply_shock(
            trigger_node_id=nid,
            shock_magnitude_pct=shock_magnitude_pct,
            max_depth=max_depth,
            duration_days=duration_days,
            margin_basis=margin_basis,
            graph=graph,
            t_matrix_bundle=ctx,
            log_to_db=False,
        )
        risk_rankings.append(
            {
                "node_id": nid,
                "name_zh": nd["name_zh"],
                "name_en": nd["name_en"],
                "short_en": meta.get("short_en", ""),
                "layer_id": nd["layer_id"],
                "entity_scope": nd.get("entity_scope", "CONSOLIDATED"),
                "duration_days": duration_days,
                "margin_basis": margin_basis,
                "downstream_affected_count": res["affected_count"] - 1,
                "own_value_added_loss_bil": res["own_value_added_loss_bil"],
                "spillover_value_added_loss_bil": res["spillover_value_added_loss_bil"],
                "spillover_multiplier": res["spillover_multiplier"],
                "systemic_value_added_loss_bil": res["total_value_added_loss_bil"],
                "systemic_operating_profit_loss_bil": res["total_operating_profit_loss_bil"],
                "systemic_revenue_at_risk_bil": res["total_revenue_at_risk_bil"],
                "systemic_value_loss_bil": res["total_value_added_loss_bil"],  # Backward-compatible field
                "ghosh_linear_multiplier": res["ghosh_linear_multiplier"],
                "ghosh_normalized_multiplier": res["ghosh_normalized_multiplier"],
                "matrix_l1_norm": res["matrix_l1_norm"],
                "matrix_linf_norm": res["matrix_linf_norm"],
                "max_depth": res["max_propagation_depth"],
            }
        )

    risk_rankings.sort(
        key=lambda x: (
            x["spillover_value_added_loss_bil"],
            x["downstream_affected_count"],
            x["systemic_value_added_loss_bil"],
        ),
        reverse=True,
    )
    return risk_rankings
