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
import math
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


def _log_simulation_to_db(
    result: Dict[str, Any],
    db_path: Optional[Path] = None,
    scenario_type: str = "SINGLE_SUPPLY",
    scenario_label: Optional[str] = None,
    request_params: Optional[Dict[str, Any]] = None,
) -> Optional[int]:
    """將單次/多點/切邊/反向需求模擬結果以結構化格式寫入 shock_simulation_logs 資料表以支援稽核與重播"""
    conn: Optional[sqlite3.Connection] = None
    try:
        conn = get_db_connection(db_path)
        cursor = conn.cursor()

        margin_basis = str(result.get("margin_basis") or "ttm")
        duration_days = int(result.get("duration_days") or 90)
        prop_depth = int(result.get("max_propagation_depth") or 0)
        resolved_label = scenario_label or result.get("scenario_label")

        if scenario_type == "DEMAND_PULL":
            triggers = result.get("demand_triggers") or []
            trigger_node_id = triggers[0]["node_id"] if triggers else None
            shock_mag = (
                round(sum(float(t["contraction_pct"]) for t in triggers) / len(triggers), 2)
                if triggers
                else 0.0
            )
            total_va = float(result.get("total_bullwhip_va_loss_bil") or 0.0)
            total_op = float(result.get("total_bullwhip_op_loss_bil") or 0.0)
            totals: Dict[str, Any] = {
                "affected_count": int(result.get("affected_count") or 0),
                "upstream_affected_count": int(result.get("upstream_affected_count") or 0),
                "total_linear_revenue_loss_bil": float(result.get("total_linear_revenue_loss_bil") or 0.0),
                "total_bullwhip_revenue_loss_bil": float(result.get("total_bullwhip_revenue_loss_bil") or 0.0),
                "total_linear_va_loss_bil": float(result.get("total_linear_va_loss_bil") or 0.0),
                "total_bullwhip_va_loss_bil": total_va,
                "total_linear_op_loss_bil": float(result.get("total_linear_op_loss_bil") or 0.0),
                "total_bullwhip_op_loss_bil": total_op,
                "avg_bullwhip_amplification": float(result.get("avg_bullwhip_amplification") or 1.0),
                "max_propagation_depth": prop_depth,
            }
            breakdown_nodes = [
                {
                    "node_id": item["node_id"],
                    "name_zh": item.get("name_zh", ""),
                    "short_en": item.get("short_en", ""),
                    "layer_id": item.get("layer_id"),
                    "depth": item["depth"],
                    "is_trigger": bool(item.get("is_trigger")),
                    "linear_order_drop_pct": item["linear_order_drop_pct"],
                    "bullwhip_order_drop_pct": item["bullwhip_order_drop_pct"],
                    "linear_revenue_loss_bil": item["linear_revenue_loss_bil"],
                    "bullwhip_revenue_loss_bil": item["bullwhip_revenue_loss_bil"],
                    "linear_va_loss_bil": item["linear_va_loss_bil"],
                    "bullwhip_va_loss_bil": item["bullwhip_va_loss_bil"],
                    "linear_op_loss_bil": item["linear_op_loss_bil"],
                    "bullwhip_op_loss_bil": item["bullwhip_op_loss_bil"],
                }
                for item in result.get("affected_nodes", [])
            ]
        elif scenario_type in ("MULTI_SUPPLY", "EDGE_BLOCK"):
            triggers = result.get("triggers") or []
            blocked = result.get("blocked_edges") or []
            trigger_node_id = triggers[0]["node_id"] if triggers else None
            if triggers:
                shock_mag = round(
                    sum(float(t["shock_magnitude_pct"]) for t in triggers) / len(triggers), 2
                )
            elif blocked:
                shock_mag = round(
                    sum(float(b["block_pct"]) for b in blocked) / len(blocked), 2
                )
            else:
                shock_mag = 0.0
            total_va = float(result.get("total_value_added_loss_bil") or 0.0)
            total_op = float(result.get("total_operating_profit_loss_bil") or 0.0)
            totals = {
                "affected_count": int(result.get("affected_count") or 0),
                "trigger_count": len(triggers),
                "blocked_edge_count": len(blocked),
                "total_revenue_at_risk_bil": float(result.get("total_revenue_at_risk_bil") or 0.0),
                "total_value_added_loss_bil": total_va,
                "own_value_added_loss_bil": float(result.get("own_value_added_loss_bil") or 0.0),
                "spillover_value_added_loss_bil": float(result.get("spillover_value_added_loss_bil") or 0.0),
                "total_operating_profit_loss_bil": total_op,
                "total_exporter_revenue_foregone_bil": float(
                    result.get("total_exporter_revenue_foregone_bil") or 0.0
                ),
                "total_exporter_va_foregone_bil": float(result.get("total_exporter_va_foregone_bil") or 0.0),
                "total_exporter_op_foregone_bil": float(result.get("total_exporter_op_foregone_bil") or 0.0),
                "max_propagation_depth": prop_depth,
            }
            breakdown_nodes = [
                {
                    "node_id": item["node_id"],
                    "name_zh": item.get("name_zh", ""),
                    "short_en": item.get("short_en", ""),
                    "layer_id": item.get("layer_id"),
                    "severity_pct": item["severity_pct"],
                    "depth": item["depth"],
                    "is_trigger": bool(item.get("is_trigger")),
                    "is_blocked_buyer": bool(item.get("is_blocked_buyer")),
                    "revenue_at_risk_bil": item["revenue_at_risk_bil"],
                    "value_added_loss_bil": item["value_added_loss_bil"],
                    "operating_profit_loss_bil": item["operating_profit_loss_bil"],
                }
                for item in result.get("affected_nodes", [])
            ]
        else:
            trigger_node_id = result["trigger_node"]["node_id"]
            shock_mag = float(result["shock_magnitude_pct"])
            total_va = float(result["total_value_added_loss_bil"])
            total_op = float(result["total_operating_profit_loss_bil"])
            totals = {
                "affected_count": int(result.get("affected_count") or 0),
                "total_revenue_at_risk_bil": float(result.get("total_revenue_at_risk_bil") or 0.0),
                "total_value_added_loss_bil": total_va,
                "own_value_added_loss_bil": float(result.get("own_value_added_loss_bil") or 0.0),
                "spillover_value_added_loss_bil": float(result.get("spillover_value_added_loss_bil") or 0.0),
                "total_operating_profit_loss_bil": total_op,
                "max_propagation_depth": prop_depth,
            }
            breakdown_nodes = [
                {
                    "node_id": item["node_id"],
                    "name_zh": item.get("name_zh", ""),
                    "short_en": item.get("short_en", ""),
                    "layer_id": item.get("layer_id"),
                    "severity_pct": item["severity_pct"],
                    "depth": item["depth"],
                    "is_trigger": bool(item.get("is_trigger")),
                    "revenue_at_risk_bil": item["revenue_at_risk_bil"],
                    "value_added_loss_bil": item["value_added_loss_bil"],
                    "operating_profit_loss_bil": item["operating_profit_loss_bil"],
                }
                for item in result["affected_nodes"]
            ]

        structured_breakdown: Dict[str, Any] = {
            "schema_version": 2,
            "scenario_type": scenario_type,
            "margin_basis": margin_basis,
            "scenario_label": resolved_label,
            "request_params": request_params or {},
            "totals": totals,
            "affected_count": int(result.get("affected_count") or 0),
            "nodes": breakdown_nodes,
            "simulation_result": result,
        }

        cursor.execute(
            """
            INSERT INTO shock_simulation_logs (
                scenario_type,
                margin_basis,
                scenario_label,
                shock_trigger_node,
                shock_magnitude_pct,
                duration_days,
                propagation_depth,
                total_estimated_impact_usd_bil,
                total_operating_profit_loss_usd_bil,
                result_breakdown
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                scenario_type,
                margin_basis,
                resolved_label,
                trigger_node_id,
                shock_mag,
                duration_days,
                prop_depth,
                total_va,
                total_op,
                json.dumps(structured_breakdown, ensure_ascii=False),
            ),
        )
        conn.commit()
        return int(cursor.lastrowid) if cursor.lastrowid is not None else None
    except Exception as exc:
        logger.warning("Failed to persist shock_simulation_logs entry: %s", exc)
        return None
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
        sim_id = _log_simulation_to_db(
            result,
            db_path=db_path,
            scenario_type="SINGLE_SUPPLY",
            request_params={
                "node_id": trigger_node_id,
                "shock_pct": shock_pct_clamped,
                "duration_days": duration_days,
                "max_depth": max_depth,
                "margin_basis": margin_basis,
            },
        )
        if sim_id is not None:
            result["simulation_id"] = sim_id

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


# ==============================================================================
# Phase 3A Module 1: Geopolitical Restrictions, Multi-Origin & Edge-Blocking Engine
# ==============================================================================


def load_geopolitical_restrictions(
    db_path: Optional[Path] = None,
    node_id: Optional[str] = None,
    regulating_country: Optional[str] = None,
    target_country: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """
    載入地緣政治與出口管制法規引用紀錄 (geopolitical_restrictions)，支援依節點與管轄國/目標國篩選。
    """
    target_db = Path(db_path) if db_path is not None else DB_PATH
    if not target_db.exists():
        return []

    conn: Optional[sqlite3.Connection] = None
    try:
        conn = get_db_connection(target_db)
        cursor = conn.cursor()
        clauses: List[str] = []
        params: List[Any] = []
        if node_id:
            clauses.append("gr.node_id = ?")
            params.append(node_id)
        if regulating_country:
            clauses.append("UPPER(gr.regulating_country) = UPPER(?)")
            params.append(regulating_country.strip())
        if target_country:
            clauses.append("UPPER(gr.target_country) = UPPER(?)")
            params.append(target_country.strip())

        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        cursor.execute(
            f"""
            SELECT
                gr.restriction_id,
                gr.regulating_country,
                gr.target_country,
                gr.node_id,
                gr.rule_name,
                gr.threshold_description,
                gr.effective_date,
                n.name_zh AS node_name_zh,
                n.name_en AS node_name_en,
                n.layer_id AS node_layer_id,
                n.metadata AS node_metadata
            FROM geopolitical_restrictions gr
            LEFT JOIN nodes n ON gr.node_id = n.node_id
            {where_sql}
            ORDER BY gr.effective_date DESC, gr.restriction_id ASC
            """,
            params,
        )
        out: List[Dict[str, Any]] = []
        for row in cursor.fetchall():
            d = dict(row)
            raw_meta = d.pop("node_metadata", None)
            meta = {}
            if isinstance(raw_meta, str):
                try:
                    meta = json.loads(raw_meta)
                except Exception:
                    meta = {}
            elif isinstance(raw_meta, dict):
                meta = raw_meta
            d["node_short_en"] = meta.get("short_en", "")
            out.append(d)
        return out
    except sqlite3.OperationalError:
        return []
    finally:
        if conn is not None:
            conn.close()


def _match_applied_restrictions(
    graph: SupplyGraphCache,
    trigger_node_ids: List[str],
    blocked_edges: List[Tuple[str, str]],
    db_path: Optional[Path] = None,
) -> List[Dict[str, Any]]:
    """
    從 geopolitical_restrictions 匹配與目前多點衝擊或雙邊切邊情境直接相關之真實出口管制法規引用。
    """
    all_rows = load_geopolitical_restrictions(db_path=db_path)
    if not all_rows:
        return []

    trig_set = set(trigger_node_ids)
    blocked_src_set = {u for u, _ in blocked_edges}
    blocked_tgt_set = {v for _, v in blocked_edges}
    blocked_nodes = blocked_src_set | blocked_tgt_set
    blocked_tgt_countries = {
        str(graph.nodes_data[v].get("headquarters_country") or (graph.nodes_data[v].get("metadata") or {}).get("country") or "").upper()
        for v in blocked_tgt_set
        if v in graph.nodes_data
    }

    matched: List[Dict[str, Any]] = []
    seen_ids = set()
    for r in all_rows:
        rid = r["restriction_id"]
        if rid in seen_ids:
            continue
        rnid = r.get("node_id")
        rtgt = str(r.get("target_country") or "").upper()

        is_hit = False
        if blocked_edges and rnid in blocked_nodes:
            if not blocked_tgt_countries or rtgt in blocked_tgt_countries:
                is_hit = True
        if not is_hit and rnid in trig_set:
            is_hit = True

        if is_hit:
            seen_ids.add(rid)
            matched.append(r)

    return matched


def simulate_multi_shock(
    triggers: Optional[List[Dict[str, Any]]] = None,
    blocked_edges: Optional[List[Dict[str, Any]]] = None,
    duration_days: int = 90,
    max_depth: int = 5,
    margin_basis: str = "ttm",
    correlation_mode: str = "common_factor",
    scenario_label: Optional[str] = None,
    graph: Optional[SupplyGraphCache] = None,
    t_matrix_bundle: Optional[TransmissionContext] = None,
    log_to_db: bool = True,
    db_path: Optional[Path] = None,
) -> Dict[str, Any]:
    """
    執行多點外生斷鏈與雙邊切邊反事實模擬 (Multi-Origin + Bilateral Export-Control Edge Blocking)：
    1. 同 MECE 次產業競爭供應商加總衝擊 (Within-Subsector Additive Disruption)：
       當同一 MECE 次產業內多家競爭供應商同時受衝擊或遭切邊（如 Samsung Memory + SK Hynix，或 AMAT + Lam Research），
       其正規化競爭份額貢獻採線性加總 min(1.0, sum_i contrib_i)，準確捕捉備援供應商同時流失之非線性跳升。
    2. 跨次產業關聯模式 (Cross-Subsector Aggregation)：
       - correlation_mode == 'common_factor' (預設，單一區域危機/聯合出口管制)：採 Fréchet-Hoeffding 共單調瓶頸 max_g，避免偽獨立膨脹。
       - correlation_mode == 'independent' (真正獨立多災共發)：採 O-Ring 獨立聯集 1 - prod_g (1 - s_{g,j})，滿足 common_factor <= independent <= 100%。
    3. 雙邊切邊出口管制反事實 (Bilateral Edge Blocking)：
       切斷有向邊 e=(u->v) 幅度 block_pct 絕不減損供應商 u 對其他未受限客戶之產能 (例如 ASML->TSMC 嚴格維持 0% 受損)，
       並同步計算：(a) 受限買方 v 及其下游斷鏈 VAaR / OPaR / RevRisk；(b) 出口商 u 直接喪失之營收、附加價值與營業利益 (exporter_losses)。
    """
    if graph is None:
        graph = load_supply_graph(db_path)

    if margin_basis not in ("ttm", "through_the_cycle"):
        raise ValueError(f"不支援之 margin_basis: {margin_basis} (僅允許 'ttm' 或 'through_the_cycle')")
    if correlation_mode not in ("common_factor", "independent"):
        raise ValueError(f"不支援之 correlation_mode: {correlation_mode} (僅允許 'common_factor' 或 'independent')")

    max_depth = max(0, int(max_depth))
    duration_days = max(1, min(int(duration_days), 365))

    if isinstance(t_matrix_bundle, TransmissionContext) and t_matrix_bundle.duration_days == duration_days:
        ctx = t_matrix_bundle
    else:
        ctx = build_transmission_context(graph, duration_days=duration_days)

    # 正規化並驗證多點觸發清單 (同節點重複時取最大衝擊幅度)
    trigger_pct_by_id: Dict[str, float] = {}
    for item in triggers or []:
        nid = str(item["node_id"])
        if nid not in graph.id_to_idx:
            raise ValueError(f"節點不存在: {nid}")
        mag = float(np.clip(float(item["shock_magnitude_pct"]), 0.0, 100.0))
        if mag > trigger_pct_by_id.get(nid, 0.0):
            trigger_pct_by_id[nid] = mag

    # 正規化並驗證雙邊切邊清單 (同源同標重複時取最大切斷比例)
    blocked_pct_by_pair: Dict[Tuple[str, str], float] = {}
    for item in blocked_edges or []:
        u = str(item["source_node_id"])
        v = str(item["target_node_id"])
        if u not in graph.id_to_idx:
            raise ValueError(f"節點不存在: {u}")
        if v not in graph.id_to_idx:
            raise ValueError(f"節點不存在: {v}")
        bp = float(np.clip(float(item["block_pct"]), 0.0, 100.0))
        if bp > blocked_pct_by_pair.get((u, v), 0.0):
            blocked_pct_by_pair[(u, v)] = bp

    if not trigger_pct_by_id and not blocked_pct_by_pair:
        raise ValueError("必須至少指定一個衝擊源 (triggers) 或一條切斷邊 (blocked_edges)")

    n = len(graph.node_ids)
    trigger_sev: Dict[int, float] = {
        graph.id_to_idx[nid]: pct / 100.0 for nid, pct in trigger_pct_by_id.items() if pct > 0.0
    }

    # 建立切邊索引與實際匹配之圖譜邊資料 (同時供出口商營收損失與買方切邊衝擊使用)
    raw_edges_by_pair: Dict[Tuple[str, str], List[Dict[str, Any]]] = {}
    for e in graph.edges:
        if e.get("relation_type") not in PROPAGATION_RELATION_TYPES:
            continue
        raw_edges_by_pair.setdefault((e["source_node_id"], e["target_node_id"]), []).append(e)

    blocked_pair_frac: Dict[Tuple[int, int], float] = {}
    blocked_edge_ids_set = set()
    blocked_target_indices = set()
    blocked_edges_summary: List[Dict[str, Any]] = []

    for (u, v), bp in sorted(blocked_pct_by_pair.items()):
        if bp <= 0.0:
            continue
        matched_raw = raw_edges_by_pair.get((u, v))
        if not matched_raw:
            raise ValueError(f"依賴邊不存在: {u} -> {v}")
        u_idx = graph.id_to_idx[u]
        v_idx = graph.id_to_idx[v]
        blocked_pair_frac[(u_idx, v_idx)] = bp / 100.0
        blocked_target_indices.add(v_idx)

        u_nd = graph.nodes_data[u]
        v_nd = graph.nodes_data[v]
        u_meta = u_nd.get("metadata") or {}
        v_meta = v_nd.get("metadata") or {}
        for re_obj in matched_raw:
            eid = re_obj.get("edge_id")
            if eid is not None:
                blocked_edge_ids_set.add(int(eid))
            share_pct = float(
                re_obj["supplier_revenue_share_pct"]
                if re_obj.get("supplier_revenue_share_pct") is not None
                else (re_obj.get("revenue_exposure_pct") or 0.0)
            )
            blocked_edges_summary.append(
                {
                    "edge_id": eid,
                    "source_node_id": u,
                    "source_name_zh": u_nd["name_zh"],
                    "source_short_en": u_meta.get("short_en", ""),
                    "source_country": u_nd.get("headquarters_country") or u_meta.get("country"),
                    "target_node_id": v,
                    "target_name_zh": v_nd["name_zh"],
                    "target_short_en": v_meta.get("short_en", ""),
                    "target_country": v_nd.get("headquarters_country") or v_meta.get("country"),
                    "flow_channel": re_obj.get("flow_channel", "COMPONENT_BOM"),
                    "block_pct": round(bp, 2),
                    "supplier_revenue_share_pct": round(share_pct, 2),
                }
            )

    # 1. 雙緩衝 Pareto 波前傳導 (支援多點起始、持久化切邊注入、同次產業加總與跨次產業 common_factor / independent)
    target_comp_meta = ctx.target_comp_meta
    frontier: List[List[WaveState]] = [[] for _ in range(n)]
    changed_sources = set()

    for t_idx, s_dir in trigger_sev.items():
        nid = graph.node_ids[t_idx]
        frontier[t_idx] = [
            WaveState(
                lag=0.0,
                sev=s_dir,
                depth=0,
                path=(nid,),
                cum_lt=0,
                bottleneck_edge_id=None,
            )
        ]
        changed_sources.add(t_idx)

    active_edge_records: List[Tuple[int, int, int]] = []
    dur_f = float(duration_days)

    for step in range(1, max_depth + 1):
        candidate_targets_set = set()
        for src_u in changed_sources:
            for pe_out in ctx.outgoing_parsed.get(src_u, ()):
                if pe_out.dependency_weight > 0.0:
                    candidate_targets_set.add(pe_out.tgt_idx)
        if step == 1:
            candidate_targets_set.update(blocked_target_indices)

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
            sub_comp_info = target_comp_meta.get(tgt_idx, {})

            # group_comp[sub_k][src_idx] = list of (out_lag, contrib, raw_imp, parent_state, pe)
            group_comp: Dict[str, Dict[int, List[Tuple[float, float, float, WaveState, ParsedEdge]]]] = {}
            # group_noncomp[g_key] = list of WaveState
            group_noncomp: Dict[str, List[WaveState]] = {}

            for pe in in_edges:
                if pe.dependency_weight <= 0.0:
                    continue

                b_uv = blocked_pair_frac.get((pe.src_idx, tgt_idx), 0.0)
                parent_states = frontier[pe.src_idx]
                if not parent_states and b_uv <= 0.0:
                    continue

                w_comp, num_comp = sub_comp_info.get(pe.subsector_key, (0.0, 0))
                is_competitive_ces = (not pe.is_single_source) and (num_comp >= 2)
                denom = max(w_comp, 1.0) if is_competitive_ces else 1.0

                effective_parent_states: List[WaveState] = []
                if b_uv > 0.0:
                    # 切邊在 lag=0 直接作用於受限買方，不影響供應商對其他客戶之產能
                    effective_parent_states.append(
                        WaveState(
                            lag=0.0,
                            sev=b_uv,
                            depth=0,
                            path=(pe.src_id,),
                            cum_lt=0,
                            bottleneck_edge_id=None,
                        )
                    )
                for st in parent_states:
                    if st.depth >= max_depth or st.lag >= dur_f or st.sev <= 1e-12:
                        continue
                    if tgt_id in st.path:
                        continue
                    if b_uv > 0.0:
                        if correlation_mode == "independent":
                            comb_sev = 1.0 - (1.0 - b_uv) * (1.0 - st.sev)
                        else:
                            comb_sev = max(b_uv, st.sev)
                        effective_parent_states.append(
                            WaveState(
                                lag=st.lag,
                                sev=comb_sev,
                                depth=st.depth,
                                path=st.path,
                                cum_lt=st.cum_lt,
                                bottleneck_edge_id=st.bottleneck_edge_id,
                            )
                        )
                    else:
                        effective_parent_states.append(st)

                for st in effective_parent_states:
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

                    raw_imp = min(st.sev * tau_e, st.sev, 1.0)
                    out_lag = st.lag + pe.hop_lag_days
                    effective_imp = raw_imp / denom if is_competitive_ces else raw_imp

                    if pe.edge_id is not None and effective_imp >= 0.005:
                        if int(pe.edge_id) not in blocked_edge_ids_set:
                            active_edge_records.append((int(pe.edge_id), pe.src_idx, tgt_idx))

                    if not is_competitive_ces:
                        g_key = (
                            f"SINGLE_{pe.subsector_key}_{pe.src_idx}"
                            if pe.is_single_source
                            else f"SOLO_{pe.subsector_key}"
                        )
                        group_noncomp.setdefault(g_key, []).append(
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
                        contrib = raw_imp / denom
                        group_comp.setdefault(pe.subsector_key, {}).setdefault(pe.src_idx, []).append(
                            (out_lag, contrib, raw_imp, st, pe)
                        )

            # 合成每個 MECE 群組之 Pareto 前緣
            group_pareto: Dict[str, List[WaveState]] = {}

            for g_key, g_list in group_noncomp.items():
                pr = _prune_pareto_frontier(g_list)
                if pr:
                    group_pareto[g_key] = pr

            for sub_k, src_map in group_comp.items():
                cand_lags = sorted(
                    {round(entry[0], 6) for entries in src_map.values() for entry in entries}
                )
                sub_states: List[WaveState] = []
                for l_thresh in cand_lags:
                    weighted_sum = 0.0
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
                        k_dom = (-best_e[1], best_e[3].depth, best_e[0], best_e[4].src_id)
                        if dom_key is None or k_dom < dom_key:
                            dom_key = k_dom
                            dom_choice = best_e

                    if dom_choice is None:
                        continue
                    # 同 MECE 次產業競爭供應商加總衝擊，嚴格封頂 1.0 (捕捉備援同時喪失)
                    group_sev = float(np.clip(weighted_sum, 0.0, 1.0))
                    dom_st = dom_choice[3]
                    dom_pe = dom_choice[4]
                    sub_states.append(
                        WaveState(
                            lag=l_thresh,
                            sev=group_sev,
                            depth=dom_st.depth + 1,
                            path=dom_st.path + (tgt_id,),
                            cum_lt=dom_st.cum_lt + dom_pe.lead_time_days,
                            bottleneck_edge_id=dom_pe.edge_id,
                        )
                    )
                pr_sub = _prune_pareto_frontier(sub_states)
                if pr_sub:
                    group_pareto[f"COMP_{sub_k}"] = pr_sub

            # 跨次產業聚合：common_factor (共單調瓶頸 max_g) vs independent (O-Ring 獨立聯集 1 - prod_g(1 - s_g))
            if correlation_mode == "common_factor":
                for g_states in group_pareto.values():
                    candidates.extend(g_states)
            else:
                direct_s = trigger_sev.get(tgt_idx, 0.0)
                all_lags = {
                    round(st.lag, 6) for g_states in group_pareto.values() for st in g_states
                }
                if direct_s > 0.0:
                    all_lags.add(0.0)

                for l_thresh in sorted(all_lags):
                    surv = 1.0 - direct_s
                    dom_state: Optional[WaveState] = None
                    if direct_s > 0.0:
                        dom_state = WaveState(
                            lag=0.0,
                            sev=direct_s,
                            depth=0,
                            path=(tgt_id,),
                            cum_lt=0,
                            bottleneck_edge_id=None,
                        )

                    for g_states in group_pareto.values():
                        eligible_g = [st for st in g_states if round(st.lag, 6) <= l_thresh]
                        if not eligible_g:
                            continue
                        best_g = eligible_g[-1]  # Pareto 前緣依 lag 升冪、sev 升冪排列，末項即為最大受損
                        surv *= 1.0 - best_g.sev
                        if dom_state is None or (
                            -best_g.sev,
                            best_g.depth,
                            round(best_g.lag, 6),
                            best_g.path,
                        ) < (
                            -dom_state.sev,
                            dom_state.depth,
                            round(dom_state.lag, 6),
                            dom_state.path,
                        ):
                            dom_state = best_g

                    if dom_state is None:
                        continue
                    combined_sev = float(np.clip(1.0 - surv, 0.0, 1.0))
                    if combined_sev > 1e-12:
                        candidates.append(
                            WaveState(
                                lag=l_thresh,
                                sev=combined_sev,
                                depth=dom_state.depth,
                                path=dom_state.path,
                                cum_lt=dom_state.cum_lt,
                                bottleneck_edge_id=dom_state.bottleneck_edge_id,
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

    # 2. 讀出各節點最高衝擊狀態
    s = np.zeros(n, dtype=np.float64)
    best_path: Dict[int, List[str]] = {}
    best_depth: Dict[int, int] = {}
    best_cum_lt: Dict[int, int] = {}
    best_cum_lag: Dict[int, float] = {}
    bottleneck_edge_by_node: Dict[int, Optional[int]] = {}

    for idx in range(n):
        if not frontier[idx]:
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

    affected_idx_set = {
        idx for idx in range(n) if idx in trigger_sev or round(float(s[idx]) * 100.0, 2) >= 0.5
    }
    active_edge_ids_set = set()
    bottleneck_edge_ids_set = set()

    for idx in affected_idx_set:
        beid = bottleneck_edge_by_node.get(idx)
        if beid is not None:
            if int(beid) not in blocked_edge_ids_set:
                bottleneck_edge_ids_set.add(int(beid))
                active_edge_ids_set.add(int(beid))

    for eid, src_idx, tgt_idx in active_edge_records:
        if src_idx in affected_idx_set and tgt_idx in affected_idx_set:
            active_edge_ids_set.add(int(eid))

    active_propagation_edge_ids = sorted(active_edge_ids_set)
    bottleneck_edge_ids = sorted(bottleneck_edge_ids_set)
    blocked_edge_ids = sorted(blocked_edge_ids_set)

    # 3. 買方供給斷鏈損失彙整 (Own vs. Spillover VAaR / OPaR / Revenue at Risk)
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
        is_trigger = idx in trigger_sev
        is_blocked_buyer = idx in blocked_target_indices and sev_pct >= 0.5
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

        if entity_scope == "INTERNAL_DIVISION" or seg_ratio <= 0.0:
            effective_seg_rev = 0.0
            rev_risk = 0.0
            va_loss = 0.0
            op_loss = 0.0
        else:
            effective_seg_rev = ann_rev * seg_ratio
            rev_risk = effective_seg_rev * time_fraction * float(s[idx])
            va_loss = effective_seg_rev * (max(eff_gm_pct, 0.0) / 100.0) * time_fraction * float(s[idx])
            op_loss = effective_seg_rev * (max(eff_om_pct, 0.0) / 100.0) * time_fraction * float(s[idx])

        total_rev_risk_bil += rev_risk
        total_va_loss_bil += va_loss
        total_op_loss_bil += op_loss
        if is_trigger:
            own_rev_risk_bil += rev_risk
            own_va_loss_bil += va_loss
            own_op_loss_bil += op_loss

        affected_nodes.append(
            {
                "node_id": nid,
                "name_zh": nd["name_zh"],
                "name_en": nd["name_en"],
                "short_en": meta.get("short_en", ""),
                "layer_id": nd["layer_id"],
                "headquarters_country": nd.get("headquarters_country") or meta.get("country"),
                "severity_pct": sev_pct,
                "depth": best_depth.get(idx, 0),
                "cumulative_lead_time_days": best_cum_lt.get(idx, 0),
                "cumulative_lag_days": round(best_cum_lag.get(idx, 0.0), 1),
                "is_trigger": is_trigger,
                "is_blocked_buyer": is_blocked_buyer,
                "path": best_path.get(idx, [nid]),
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
                "est_value_loss_bil": round(va_loss, 3),
                "metadata": meta,
            }
        )

    affected_nodes.sort(
        key=lambda x: (x["is_trigger"], x["is_blocked_buyer"], x["severity_pct"], x["value_added_loss_bil"]),
        reverse=True,
    )

    spillover_rev_risk_bil = max(total_rev_risk_bil - own_rev_risk_bil, 0.0)
    spillover_va_loss_bil = max(total_va_loss_bil - own_va_loss_bil, 0.0)
    spillover_op_loss_bil = max(total_op_loss_bil - own_op_loss_bil, 0.0)
    spillover_multiplier = (
        round(total_va_loss_bil / own_va_loss_bil, 4) if own_va_loss_bil > 1e-6 else None
    )

    # 4. 出口商直接受損 (Exporter Foregone Revenue / VAaR / OPaR from Blocked Edges)
    exporter_agg: Dict[str, Dict[str, Any]] = {}
    for b_entry in blocked_edges_summary:
        u = b_entry["source_node_id"]
        rec = exporter_agg.setdefault(
            u,
            {
                "node_id": u,
                "blocked_targets": [],
                "effective_share_frac": 0.0,
            },
        )
        eff_frac = (b_entry["supplier_revenue_share_pct"] / 100.0) * (b_entry["block_pct"] / 100.0)
        rec["effective_share_frac"] += eff_frac
        rec["blocked_targets"].append(
            {
                "edge_id": b_entry["edge_id"],
                "target_node_id": b_entry["target_node_id"],
                "target_name_zh": b_entry["target_name_zh"],
                "target_short_en": b_entry["target_short_en"],
                "block_pct": b_entry["block_pct"],
                "supplier_revenue_share_pct": b_entry["supplier_revenue_share_pct"],
            }
        )

    exporter_losses: List[Dict[str, Any]] = []
    total_exp_rev = 0.0
    total_exp_va = 0.0
    total_exp_op = 0.0

    for u, rec in exporter_agg.items():
        nd = graph.nodes_data[u]
        meta = nd.get("metadata") or {}
        entity_scope = nd.get("entity_scope") or "CONSOLIDATED"
        seg_ratio = float(nd["segment_revenue_ratio"] if nd.get("segment_revenue_ratio") is not None else 1.0)
        ann_rev = float(nd["annual_revenue_usd_bil"] if nd.get("annual_revenue_usd_bil") is not None else 0.0)
        eff_gm_pct, eff_om_pct = _resolve_effective_margins(nd, margin_basis=margin_basis)
        clamped_share_frac = min(1.0, max(0.0, float(rec["effective_share_frac"])))

        if entity_scope == "INTERNAL_DIVISION" or seg_ratio <= 0.0:
            rev_fg = 0.0
            va_fg = 0.0
            op_fg = 0.0
        else:
            seg_rev_u = ann_rev * seg_ratio
            rev_fg = seg_rev_u * clamped_share_frac * time_fraction
            va_fg = rev_fg * (max(eff_gm_pct, 0.0) / 100.0)
            op_fg = rev_fg * (max(eff_om_pct, 0.0) / 100.0)

        total_exp_rev += rev_fg
        total_exp_va += va_fg
        total_exp_op += op_fg

        exporter_losses.append(
            {
                "node_id": u,
                "name_zh": nd["name_zh"],
                "name_en": nd["name_en"],
                "short_en": meta.get("short_en", ""),
                "layer_id": nd["layer_id"],
                "headquarters_country": nd.get("headquarters_country") or meta.get("country"),
                "entity_scope": entity_scope,
                "segment_revenue_ratio": seg_ratio,
                "blocked_targets": rec["blocked_targets"],
                "total_blocked_share_pct": round(clamped_share_frac * 100.0, 2),
                "revenue_foregone_bil": round(rev_fg, 3),
                "value_added_foregone_bil": round(va_fg, 3),
                "operating_profit_foregone_bil": round(op_fg, 3),
            }
        )

    exporter_losses.sort(
        key=lambda x: (x["revenue_foregone_bil"], x["value_added_foregone_bil"], x["node_id"]),
        reverse=True,
    )

    # 5. 各層級彙總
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

    # 正規化觸發源摘要與對應法規引用
    trigger_summaries: List[Dict[str, Any]] = []
    for nid, pct in sorted(trigger_pct_by_id.items()):
        nd = graph.nodes_data[nid]
        gm_eff, om_eff = _resolve_effective_margins(nd, margin_basis=margin_basis)
        summary = _build_trigger_node_summary(nd, gm_eff, om_eff)
        summary["shock_magnitude_pct"] = round(pct, 2)
        trigger_summaries.append(summary)

    applied_restrictions = _match_applied_restrictions(
        graph=graph,
        trigger_node_ids=list(trigger_pct_by_id.keys()),
        blocked_edges=list(blocked_pct_by_pair.keys()),
        db_path=db_path,
    )

    scenario_type = "EDGE_BLOCK" if (blocked_edges_summary and not trigger_summaries) else "MULTI_SUPPLY"
    max_prop_depth = max((x["depth"] for x in affected_nodes), default=0)

    result = {
        "scenario_type": scenario_type,
        "scenario_label": scenario_label,
        "correlation_mode": correlation_mode,
        "duration_days": duration_days,
        "margin_basis": margin_basis,
        "max_depth": max_depth,
        "triggers": trigger_summaries,
        "blocked_edges": blocked_edges_summary,
        "blocked_edge_ids": blocked_edge_ids,
        "active_propagation_edge_ids": active_propagation_edge_ids,
        "bottleneck_edge_ids": bottleneck_edge_ids,
        "applied_restrictions": applied_restrictions,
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
        "exporter_losses": exporter_losses,
        "total_exporter_revenue_foregone_bil": round(total_exp_rev, 2),
        "total_exporter_va_foregone_bil": round(total_exp_va, 2),
        "total_exporter_op_foregone_bil": round(total_exp_op, 2),
        "max_propagation_depth": max_prop_depth,
        "layer_summary": sorted(layer_summary.values(), key=lambda x: x["layer_id"]),
        "affected_nodes": affected_nodes,
    }

    if log_to_db:
        sim_id = _log_simulation_to_db(
            result,
            db_path=db_path,
            scenario_type=scenario_type,
            scenario_label=scenario_label,
            request_params={
                "triggers": [
                    {"node_id": nid, "shock_magnitude_pct": round(pct, 2)}
                    for nid, pct in sorted(trigger_pct_by_id.items())
                ],
                "blocked_edges": [
                    {"source_node_id": u, "target_node_id": v, "block_pct": round(bp, 2)}
                    for (u, v), bp in sorted(blocked_pct_by_pair.items())
                ],
                "duration_days": duration_days,
                "max_depth": max_depth,
                "margin_basis": margin_basis,
                "correlation_mode": correlation_mode,
                "scenario_label": scenario_label,
            },
        )
        if sim_id is not None:
            result["simulation_id"] = sim_id

    return result


# ==============================================================================
# Phase 3A Module 2: Backward Leontief Demand Contraction & Bullwhip Simulator
# ==============================================================================


def _apply_bullwhip_channel(
    q_buyer: float,
    flow_channel: str,
    buyer_dio: float,
    duration_days: int,
    bullwhip_lambda: float,
    capex_accelerator: float,
) -> Tuple[float, float]:
    """
    依實體傳導通道計算單邊反向長鞭效應放大後之訂單跌幅 (strictly in [q_buyer, 1.0])：
    - CONSUMABLE_OPEX / COMPONENT_BOM:
        Lee et al. (1997) 有界去庫存乘數 m_uv = clip(1 + lambda * min(DIO_v / T, 1.0), 1.0, 1.5)
    - CAPEX_EQUIPMENT:
        Clark 資本財加速因子 (capex_accelerator in [1.0, 1.8]) 僅作用於 75% 新機台出貨營收，
        保留 25% 既裝機台維運/備品剛性下限 (線性 1.0x)，嚴格滿足 q <= 0.75*min(1, acc*q) + 0.25*q <= 1.0。
    - RND_IP_LICENSE / CAPEX_INFRA:
        不放大 (1.0x)。
    """
    q = float(np.clip(q_buyer, 0.0, 1.0))
    if q <= 0.0:
        return 0.0, 1.0

    ch = flow_channel if flow_channel in VALID_FLOW_CHANNELS else "COMPONENT_BOM"
    if ch in ("CONSUMABLE_OPEX", "COMPONENT_BOM"):
        dio = max(float(buyer_dio), 0.0)
        lam = float(np.clip(bullwhip_lambda, 0.0, 0.5))
        m_uv = float(np.clip(1.0 + lam * min(dio / max(float(duration_days), 1.0), 1.0), 1.0, 1.5))
        eff_drop = float(np.clip(m_uv * q, q, 1.0))
        return eff_drop, eff_drop / q

    if ch == "CAPEX_EQUIPMENT":
        acc = float(np.clip(capex_accelerator, 1.0, 1.8))
        new_tool_drop = min(1.0, acc * q)
        installed_base_drop = q
        eff_drop = float(np.clip(0.75 * new_tool_drop + 0.25 * installed_base_drop, q, 1.0))
        return eff_drop, eff_drop / q

    # RND_IP_LICENSE / CAPEX_INFRA: unamplified 1.0x
    return q, 1.0


def simulate_demand_shock(
    demand_triggers: List[Dict[str, Any]],
    duration_days: int = 90,
    max_depth: int = 5,
    margin_basis: str = "ttm",
    bullwhip_lambda: float = 0.35,
    capex_accelerator: float = 1.5,
    scenario_label: Optional[str] = None,
    graph: Optional[SupplyGraphCache] = None,
    log_to_db: bool = True,
    db_path: Optional[Path] = None,
) -> Dict[str, Any]:
    """
    執行反向 Leontief 需求砍單與長鞭效應雙軌並列模擬 (Backward Demand Pull: Side-by-Side Linear vs. Bullwhip)：
    - 沿反向邊 (target -> source) 以經驗證守恆係數 r_uv = supplier_revenue_share_pct(u->v) / 100.0 (SUM_v r_uv <= 1.0) 向上游傳導。
    - 單次運算同步輸出兩套對照解：
      1. 純線性 Leontief 需求拉動 (linear_*)：q_lin(u) = min(1.0, sum_v r_uv * q_lin(v))，
         嚴格保證 0 <= linear_order_drop_pct <= max_trigger_contraction_pct (零人為放大)。
      2. 長鞭去庫存 + Clark CapEx 加速 (bullwhip_*)：
         依 flow_channel 套用 Lee et al. (1997) 去庫存乘數、25% 既裝維運下限之 CapEx 加速因子，
         嚴格保證 0 <= linear_order_drop_pct <= bullwhip_order_drop_pct <= 100.0。
    """
    if graph is None:
        graph = load_supply_graph(db_path)

    if margin_basis not in ("ttm", "through_the_cycle"):
        raise ValueError(f"不支援之 margin_basis: {margin_basis} (僅允許 'ttm' 或 'through_the_cycle')")
    if not (0.0 <= float(bullwhip_lambda) <= 0.5):
        raise ValueError("bullwhip_lambda 必須介於 0.0 與 0.5 之間")
    if not (1.0 <= float(capex_accelerator) <= 1.8):
        raise ValueError("capex_accelerator 必須介於 1.0 與 1.8 之間")

    max_depth = max(0, int(max_depth))
    duration_days = max(1, min(int(duration_days), 365))
    bullwhip_lambda_f = float(bullwhip_lambda)
    capex_accelerator_f = float(capex_accelerator)

    trigger_pct_by_id: Dict[str, float] = {}
    for item in demand_triggers or []:
        nid = str(item["node_id"])
        if nid not in graph.id_to_idx:
            raise ValueError(f"節點不存在: {nid}")
        cp = float(np.clip(float(item["contraction_pct"]), 0.0, 100.0))
        if cp > trigger_pct_by_id.get(nid, 0.0):
            trigger_pct_by_id[nid] = cp

    if not trigger_pct_by_id:
        raise ValueError("必須至少指定一個需求砍單來源節點 (demand_triggers)")

    n = len(graph.node_ids)
    direct_drop: Dict[int, float] = {
        graph.id_to_idx[nid]: pct / 100.0 for nid, pct in trigger_pct_by_id.items() if pct > 0.0
    }
    if not direct_drop:
        raise ValueError("需求砍單幅度必須大於 0%")

    max_trigger_frac = max(direct_drop.values())

    # 建構每個供應商 u 的出向營收佔比邊清單 (供反向 target -> source 拉動使用)，強制驗證 SUM_v r_uv <= 1.0
    supplier_out_edges: Dict[int, List[Dict[str, Any]]] = {}
    buyer_to_suppliers: Dict[int, List[int]] = {}
    for e in graph.edges:
        if e.get("relation_type") not in PROPAGATION_RELATION_TYPES:
            continue
        u = e["source_node_id"]
        v = e["target_node_id"]
        if u not in graph.id_to_idx or v not in graph.id_to_idx or u == v:
            continue
        share_pct = float(
            e["supplier_revenue_share_pct"]
            if e.get("supplier_revenue_share_pct") is not None
            else (e.get("revenue_exposure_pct") or 0.0)
        )
        r_uv = max(0.0, share_pct / 100.0)
        if r_uv <= 0.0:
            continue
        u_idx = graph.id_to_idx[u]
        v_idx = graph.id_to_idx[v]
        tgt_nd = graph.nodes_data[v]
        buyer_dio = float(tgt_nd["inventory_days"] if tgt_nd.get("inventory_days") is not None else 60.0)
        flow_ch = str(e.get("flow_channel") or "COMPONENT_BOM")
        if flow_ch not in VALID_FLOW_CHANNELS:
            flow_ch = "COMPONENT_BOM"
        supplier_out_edges.setdefault(u_idx, []).append(
            {
                "edge_id": e.get("edge_id"),
                "u_idx": u_idx,
                "v_idx": v_idx,
                "u_id": u,
                "v_id": v,
                "r_uv": r_uv,
                "flow_channel": flow_ch,
                "buyer_dio": buyer_dio,
            }
        )
        buyer_to_suppliers.setdefault(v_idx, []).append(u_idx)

    # 若人工合成測試圖違反單一供應商加總 <= 1.0，自動列正規化以維持行次隨機性 (真實資料庫原即 <= 1.0)
    for u_idx, elist in supplier_out_edges.items():
        row_sum = sum(x["r_uv"] for x in elist)
        if row_sum > 1.0 + 1e-9:
            for x in elist:
                x["r_uv"] = x["r_uv"] / row_sum

    # 雙緩衝反向傳導 (嚴格遵守 max_depth)
    q_lin = np.zeros(n, dtype=np.float64)
    q_bw = np.zeros(n, dtype=np.float64)
    best_path: Dict[int, List[str]] = {}
    best_depth: Dict[int, int] = {}
    dom_edge_by_node: Dict[int, Optional[int]] = {}
    changed_buyers = set()

    for idx, d0 in direct_drop.items():
        q_lin[idx] = d0
        q_bw[idx] = d0
        best_path[idx] = [graph.node_ids[idx]]
        best_depth[idx] = 0
        dom_edge_by_node[idx] = None
        changed_buyers.add(idx)

    active_demand_edge_records: List[Tuple[int, int, int]] = []

    for _step in range(1, max_depth + 1):
        if not changed_buyers:
            break

        candidate_suppliers = set()
        for b_idx in changed_buyers:
            for u_idx in buyer_to_suppliers.get(b_idx, ()):
                candidate_suppliers.add(u_idx)

        if not candidate_suppliers:
            break

        next_lin = np.copy(q_lin)
        next_bw = np.copy(q_bw)
        next_path = dict(best_path)
        next_depth = dict(best_depth)
        next_dom_edge = dict(dom_edge_by_node)
        next_changed = set()

        for u_idx in sorted(candidate_suppliers):
            u_id = graph.node_ids[u_idx]
            out_list = supplier_out_edges.get(u_idx, ())
            sum_lin = 0.0
            sum_bw = 0.0
            dom_buyer_key: Optional[Tuple[float, int, str]] = None
            dom_buyer_idx: Optional[int] = None
            dom_edge_id: Optional[int] = None

            for edge_info in out_list:
                v_idx = edge_info["v_idx"]
                r_uv = edge_info["r_uv"]
                qv_lin = float(q_lin[v_idx])
                qv_bw = float(q_bw[v_idx])
                if qv_bw <= 1e-12 and qv_lin <= 1e-12:
                    continue

                if qv_lin > 0.0:
                    sum_lin += r_uv * qv_lin

                if qv_bw > 0.0:
                    amp_drop, _ = _apply_bullwhip_channel(
                        q_buyer=qv_bw,
                        flow_channel=edge_info["flow_channel"],
                        buyer_dio=edge_info["buyer_dio"],
                        duration_days=duration_days,
                        bullwhip_lambda=bullwhip_lambda_f,
                        capex_accelerator=capex_accelerator_f,
                    )
                    contrib_bw = r_uv * amp_drop
                    sum_bw += contrib_bw

                    if edge_info["edge_id"] is not None and contrib_bw >= 0.005:
                        active_demand_edge_records.append((int(edge_info["edge_id"]), u_idx, v_idx))

                    v_path = best_path.get(v_idx)
                    v_depth = best_depth.get(v_idx, max_depth)
                    if v_path is not None and v_depth < max_depth and u_id not in v_path:
                        cand_key = (-contrib_bw, v_depth + 1, edge_info["v_id"])
                        if dom_buyer_key is None or cand_key < dom_buyer_key:
                            dom_buyer_key = cand_key
                            dom_buyer_idx = v_idx
                            dom_edge_id = (
                                int(edge_info["edge_id"]) if edge_info["edge_id"] is not None else None
                            )

            d_dir = direct_drop.get(u_idx, 0.0)
            new_lin = float(np.clip(max(d_dir, min(sum_lin, 1.0)), 0.0, max_trigger_frac))
            new_bw = float(np.clip(max(d_dir, new_lin, sum_bw), new_lin, 1.0))

            if abs(new_lin - q_lin[u_idx]) > 1e-9 or abs(new_bw - q_bw[u_idx]) > 1e-9:
                next_changed.add(u_idx)
            next_lin[u_idx] = new_lin
            next_bw[u_idx] = new_bw

            if u_idx not in direct_drop and dom_buyer_idx is not None:
                if u_idx not in next_path or new_bw > q_bw[u_idx] + 1e-9:
                    next_path[u_idx] = best_path[dom_buyer_idx] + [u_id]
                    next_depth[u_idx] = best_depth[dom_buyer_idx] + 1
                    next_dom_edge[u_idx] = dom_edge_id

        q_lin = next_lin
        q_bw = next_bw
        best_path = next_path
        best_depth = next_depth
        dom_edge_by_node = next_dom_edge
        changed_buyers = next_changed

    # 篩選受影響節點與活躍反向需求傳導邊（同時納入每個受波及節點的主導拉動邊，杜絕多邊加總 >=0.5% 卻在畫布呈孤立點）
    affected_idx_set = {
        idx for idx in range(n) if idx in direct_drop or round(float(q_bw[idx]) * 100.0, 2) >= 0.5
    }
    active_demand_edge_set = {
        eid
        for eid, u_idx, v_idx in active_demand_edge_records
        if u_idx in affected_idx_set and v_idx in affected_idx_set
    }
    for idx in affected_idx_set:
        deid = dom_edge_by_node.get(idx)
        if deid is not None:
            active_demand_edge_set.add(deid)
    active_demand_edge_ids = sorted(active_demand_edge_set)

    is_multi_buyer = len(direct_drop) >= 2
    time_fraction = duration_days / 365.0

    affected_nodes: List[Dict[str, Any]] = []
    tot_lin_rev = 0.0
    tot_bw_rev = 0.0
    tot_lin_va = 0.0
    tot_bw_va = 0.0
    tot_lin_op = 0.0
    tot_bw_op = 0.0
    amp_ratios_upstream: List[float] = []

    for idx in range(n):
        is_trigger = idx in direct_drop
        ql_raw = float(q_lin[idx])
        qb_raw = float(q_bw[idx])
        if not is_trigger and ql_raw <= 1e-12 and qb_raw <= 1e-12:
            continue

        nid = graph.node_ids[idx]
        nd = graph.nodes_data[nid]
        meta = nd.get("metadata") or {}
        entity_scope = nd.get("entity_scope") or "CONSOLIDATED"
        seg_ratio = float(nd["segment_revenue_ratio"] if nd.get("segment_revenue_ratio") is not None else 1.0)
        ann_rev = float(nd["annual_revenue_usd_bil"] if nd.get("annual_revenue_usd_bil") is not None else 0.0)
        eff_gm_pct, eff_om_pct = _resolve_effective_margins(nd, margin_basis=margin_basis)

        if is_trigger:
            effective_seg_rev = ann_rev * seg_ratio if entity_scope != "INTERNAL_DIVISION" else 0.0
            lin_rev = bw_rev = lin_va = bw_va = lin_op = bw_op = 0.0
        elif entity_scope == "INTERNAL_DIVISION" or seg_ratio <= 0.0:
            effective_seg_rev = 0.0
            lin_rev = bw_rev = lin_va = bw_va = lin_op = bw_op = 0.0
        else:
            effective_seg_rev = ann_rev * seg_ratio
            lin_rev = effective_seg_rev * time_fraction * ql_raw
            bw_rev = effective_seg_rev * time_fraction * qb_raw
            gm_pos = max(eff_gm_pct, 0.0) / 100.0
            om_pos = max(eff_om_pct, 0.0) / 100.0
            lin_va = lin_rev * gm_pos
            bw_va = bw_rev * gm_pos
            lin_op = lin_rev * om_pos
            bw_op = bw_rev * om_pos

        # 全網無偏總額於 UI 0.5% 顯示門檻之前彙總，確保純線性 Leontief 總額對長鞭參數 (lambda/capex) 嚴格不變且隨 duration_days 嚴格線性
        tot_lin_rev += lin_rev
        tot_bw_rev += bw_rev
        tot_lin_va += lin_va
        tot_bw_va += bw_va
        tot_lin_op += lin_op
        tot_bw_op += bw_op

        lin_pct = round(ql_raw * 100.0, 2)
        bw_pct = round(qb_raw * 100.0, 2)
        # 數值精度防護：確保四捨五入後仍嚴格滿足 0 <= linear <= bullwhip <= 100
        if bw_pct < lin_pct:
            bw_pct = lin_pct
        if not is_trigger and bw_pct < 0.5:
            continue

        dio = float(nd["inventory_days"] if nd.get("inventory_days") is not None else 0.0)
        elas = float(nd["elasticity_score"] if nd.get("elasticity_score") is not None else 0.3)

        amp_ratio = round(bw_pct / lin_pct, 3) if lin_pct > 1e-6 else 1.0
        if amp_ratio < 1.0:
            amp_ratio = 1.0

        if is_trigger:
            realloc_note = "需求發起端（終端砍單 / CapEx 下修來源）；金額損失聚焦上游供應鏈承壓實體，不將買方 CapEx 縮減誤計為自身營收流失。"
        elif entity_scope == "INTERNAL_DIVISION" or seg_ratio <= 0.0:
            realloc_note = "內部晶片部門 (INTERNAL_DIVISION)：作為需求傳導中繼節點，金額損失設為 $0B 以避免與母公司重複計算。"
        else:
            if is_multi_buyer:
                realloc_note = "多買方同步收縮：跨客戶產能轉單空間高度受限，上游去庫存與資本財加速效應易全面顯現。"
            elif elas <= 0.20:
                realloc_note = "單一買方砍單：該節點屬高剛性稀缺產能瓶頸，實務上可部分轉單予競爭買家以緩和淨營收衝擊。"
            else:
                realloc_note = "單一買方砍單：存在部分產能重新配置緩衝，惟短期稼動率下滑與存貨去化仍構成利潤壓力。"

        if not is_trigger and lin_pct > 0.0:
            amp_ratios_upstream.append(amp_ratio)

        affected_nodes.append(
            {
                "node_id": nid,
                "name_zh": nd["name_zh"],
                "name_en": nd["name_en"],
                "short_en": meta.get("short_en", ""),
                "layer_id": nd["layer_id"],
                "headquarters_country": nd.get("headquarters_country") or meta.get("country"),
                "is_trigger": is_trigger,
                "depth": best_depth.get(idx, 0),
                "path": best_path.get(idx, [nid]),
                "entity_scope": entity_scope,
                "segment_revenue_ratio": seg_ratio,
                "inventory_days": round(dio, 1),
                "gross_margin_pct": round(eff_gm_pct, 2),
                "operating_margin_pct": round(eff_om_pct, 2),
                "linear_order_drop_pct": lin_pct,
                "bullwhip_order_drop_pct": bw_pct,
                "amplification_ratio": amp_ratio,
                "linear_revenue_loss_bil": round(lin_rev, 3),
                "bullwhip_revenue_loss_bil": round(bw_rev, 3),
                "linear_va_loss_bil": round(lin_va, 3),
                "bullwhip_va_loss_bil": round(bw_va, 3),
                "linear_op_loss_bil": round(lin_op, 3),
                "bullwhip_op_loss_bil": round(bw_op, 3),
                "reallocation_note": realloc_note,
                "metadata": meta,
            }
        )

    affected_nodes.sort(
        key=lambda x: (x["is_trigger"], x["bullwhip_order_drop_pct"], x["bullwhip_va_loss_bil"]),
        reverse=True,
    )

    # 層級並列彙總 (Linear vs. Bullwhip)
    layer_summary: Dict[int, Dict[str, Any]] = {}
    for item in affected_nodes:
        lid = item["layer_id"]
        if lid not in layer_summary:
            layer_summary[lid] = {
                "layer_id": lid,
                "count": 0,
                "sum_lin_drop": 0.0,
                "sum_bw_drop": 0.0,
                "linear_revenue_loss_bil": 0.0,
                "bullwhip_revenue_loss_bil": 0.0,
                "linear_va_loss_bil": 0.0,
                "bullwhip_va_loss_bil": 0.0,
                "linear_op_loss_bil": 0.0,
                "bullwhip_op_loss_bil": 0.0,
            }
        ls = layer_summary[lid]
        ls["count"] += 1
        ls["sum_lin_drop"] += item["linear_order_drop_pct"]
        ls["sum_bw_drop"] += item["bullwhip_order_drop_pct"]
        ls["linear_revenue_loss_bil"] += item["linear_revenue_loss_bil"]
        ls["bullwhip_revenue_loss_bil"] += item["bullwhip_revenue_loss_bil"]
        ls["linear_va_loss_bil"] += item["linear_va_loss_bil"]
        ls["bullwhip_va_loss_bil"] += item["bullwhip_va_loss_bil"]
        ls["linear_op_loss_bil"] += item["linear_op_loss_bil"]
        ls["bullwhip_op_loss_bil"] += item["bullwhip_op_loss_bil"]

    for ls in layer_summary.values():
        cnt = max(ls["count"], 1)
        ls["avg_linear_drop_pct"] = round(ls.pop("sum_lin_drop") / cnt, 2)
        ls["avg_bullwhip_drop_pct"] = round(ls.pop("sum_bw_drop") / cnt, 2)
        ls["linear_revenue_loss_bil"] = round(ls["linear_revenue_loss_bil"], 3)
        ls["bullwhip_revenue_loss_bil"] = round(ls["bullwhip_revenue_loss_bil"], 3)
        ls["linear_va_loss_bil"] = round(ls["linear_va_loss_bil"], 3)
        ls["bullwhip_va_loss_bil"] = round(ls["bullwhip_va_loss_bil"], 3)
        ls["linear_op_loss_bil"] = round(ls["linear_op_loss_bil"], 3)
        ls["bullwhip_op_loss_bil"] = round(ls["bullwhip_op_loss_bil"], 3)

    avg_bullwhip_amp = (
        round(sum(amp_ratios_upstream) / len(amp_ratios_upstream), 3)
        if amp_ratios_upstream
        else 1.0
    )
    va_bullwhip_amp = round(tot_bw_va / tot_lin_va, 3) if tot_lin_va > 1e-6 else 1.0

    trigger_summaries: List[Dict[str, Any]] = []
    for nid, pct in sorted(trigger_pct_by_id.items()):
        nd = graph.nodes_data[nid]
        gm_eff, om_eff = _resolve_effective_margins(nd, margin_basis=margin_basis)
        summary = _build_trigger_node_summary(nd, gm_eff, om_eff)
        summary["contraction_pct"] = round(pct, 2)
        trigger_summaries.append(summary)

    if is_multi_buyer:
        externality_disclaimer = (
            "【外部性與產能重配警示｜同步全行業收縮】當多家終端巨頭同步下修資本支出或砍單時，"
            "上游晶圓代工、HBM 與設備廠跨客戶轉單 (Capacity Reallocation) 空間極度有限，實際衝擊更貼近右側「長鞭去庫存 + CapEx 加速」情境；"
            "資本設備 (CAPEX_EQUIPMENT) 已納入 25% 既裝機台維運/備品剛性下限以防止極端歸零失真。"
        )
    else:
        externality_disclaimer = (
            "【外部性與產能重配警示｜單一買方砍單】當僅單一終端大客戶砍單時，高剛性稀缺產能（如台積電先進製程、SK Hynix HBM、ASML）"
            "實務上可將釋出產能部分重新配置予競爭對手，故實際淨損失可能低於左側純線性 Leontief 理論上限；"
            "右側「長鞭效應」反映通路/組裝廠去庫存 (Lee et al. 1997) 與設備廠新機拉貨放緩之短期下修峰值。"
        )

    max_prop_depth = max((x["depth"] for x in affected_nodes), default=0)

    result = {
        "scenario_type": "DEMAND_PULL",
        "scenario_label": scenario_label,
        "duration_days": duration_days,
        "margin_basis": margin_basis,
        "max_depth": max_depth,
        "bullwhip_lambda": round(bullwhip_lambda_f, 3),
        "capex_accelerator": round(capex_accelerator_f, 3),
        "max_trigger_contraction_pct": round(max_trigger_frac * 100.0, 2),
        "demand_triggers": trigger_summaries,
        "affected_count": len(affected_nodes),
        "upstream_affected_count": max(len(affected_nodes) - len(trigger_summaries), 0),
        "total_linear_revenue_loss_bil": round(tot_lin_rev, 2),
        "total_bullwhip_revenue_loss_bil": round(tot_bw_rev, 2),
        "total_linear_va_loss_bil": round(tot_lin_va, 2),
        "total_bullwhip_va_loss_bil": round(tot_bw_va, 2),
        "total_linear_op_loss_bil": round(tot_lin_op, 2),
        "total_bullwhip_op_loss_bil": round(tot_bw_op, 2),
        "avg_bullwhip_amplification": avg_bullwhip_amp,
        "va_bullwhip_amplification": va_bullwhip_amp,
        "max_propagation_depth": max_prop_depth,
        "active_demand_edge_ids": active_demand_edge_ids,
        "externality_disclaimer": externality_disclaimer,
        "layer_summary": sorted(layer_summary.values(), key=lambda x: x["layer_id"]),
        "affected_nodes": affected_nodes,
    }

    if log_to_db:
        sim_id = _log_simulation_to_db(
            result,
            db_path=db_path,
            scenario_type="DEMAND_PULL",
            scenario_label=scenario_label,
            request_params={
                "demand_triggers": [
                    {"node_id": nid, "contraction_pct": round(pct, 2)}
                    for nid, pct in sorted(trigger_pct_by_id.items())
                ],
                "duration_days": duration_days,
                "max_depth": max_depth,
                "margin_basis": margin_basis,
                "bullwhip_lambda": round(bullwhip_lambda_f, 3),
                "capex_accelerator": round(capex_accelerator_f, 3),
                "scenario_label": scenario_label,
            },
        )
        if sim_id is not None:
            result["simulation_id"] = sim_id

    return result


# ==============================================================================
# Built-in Econometric Scenario Presets (4 Geopolitical + 2 Demand Pull)
# ==============================================================================


def get_simulation_presets(db_path: Optional[Path] = None) -> Dict[str, Any]:
    """
    動態依據資料庫節點、邊與出口管制表建構 6 大內建計量情境預設劇本：
    - 4 大地緣反事實 / 多點切邊劇本 (taiwan_strait_crisis, japan_l1_materials_embargo, us_nl_jp_china_bis_cutoff, korea_memory_shock)
    - 2 大反向需求砍單劇本 (hyperscaler_capex_cut, apple_consumer_order_cut)
    """
    graph = load_supply_graph(db_path=db_path)
    restrictions = load_geopolitical_restrictions(db_path=db_path)
    restricted_node_ids = {r["node_id"] for r in restrictions if r.get("node_id")}

    # 1. 台海危機：動態撈取所有總部位於 TW 之 24 家企業
    tw_node_ids = sorted(
        nid
        for nid, nd in graph.nodes_data.items()
        if str(nd.get("headquarters_country") or (nd.get("metadata") or {}).get("country") or "").upper() == "TW"
    )

    # 2. 日本 L1 關鍵材料與載板禁運 (9 家)
    jp_l1_targets = [
        "COMP_SHIN_ETSU",
        "COMP_SUMCO",
        "COMP_JSR",
        "COMP_TOK",
        "COMP_STELLA_CHEMIFA",
        "COMP_HOYA",
        "COMP_AJINOMOTO",
        "COMP_IBIDEN",
        "COMP_SHINKO",
    ]
    jp_l1_valid = [nid for nid in jp_l1_targets if nid in graph.nodes_data]

    # 3. 美荷日對中 BIS 聯合出口管制 (切邊模式：精準切斷 US/NL/JP -> CN 受管制邊集)
    bis_blocked_edges: List[Dict[str, Any]] = []
    seen_bis_pairs = set()
    for e in graph.edges:
        if e.get("relation_type") not in PROPAGATION_RELATION_TYPES:
            continue
        u = e["source_node_id"]
        v = e["target_node_id"]
        if (u, v) in seen_bis_pairs or u not in graph.nodes_data or v not in graph.nodes_data:
            continue
        u_nd = graph.nodes_data[u]
        v_nd = graph.nodes_data[v]
        u_c = str(u_nd.get("headquarters_country") or (u_nd.get("metadata") or {}).get("country") or "").upper()
        v_c = str(v_nd.get("headquarters_country") or (v_nd.get("metadata") or {}).get("country") or "").upper()
        if u_c not in ("US", "NL", "JP") or v_c != "CN":
            continue
        u_geo = str(u_nd.get("geopolitical_status") or "CLEAN")
        v_geo = str(v_nd.get("geopolitical_status") or "CLEAN")
        is_regulated_edge = (
            u in restricted_node_ids
            or v in restricted_node_ids
            or u_geo in ("EXPORT_CONTROLLED", "ENTITY_LIST")
            or v_geo in ("EXPORT_CONTROLLED", "ENTITY_LIST")
        )
        if not is_regulated_edge:
            continue
        seen_bis_pairs.add((u, v))
        bis_blocked_edges.append(
            {
                "source_node_id": u,
                "target_node_id": v,
                "block_pct": 100.0,
            }
        )
    bis_blocked_edges.sort(key=lambda x: (x["source_node_id"], x["target_node_id"]))

    # 4. 韓系記憶體雙巨頭衝擊
    kr_memory_valid = [
        nid for nid in ("COMP_SAMSUNG_MEMORY", "COMP_SK_HYNIX") if nid in graph.nodes_data
    ]

    # 5 & 6. 反向需求砍單劇本
    hyperscaler_valid = [
        nid
        for nid in ("COMP_MICROSOFT", "COMP_AMAZON", "COMP_GOOGLE", "COMP_META")
        if nid in graph.nodes_data
    ]
    apple_valid = ["COMP_APPLE"] if "COMP_APPLE" in graph.nodes_data else []

    geopolitical_presets = [
        {
            "preset_id": "taiwan_strait_crisis",
            "category": "geopolitical",
            "mode": "multi_shock",
            "title_zh": f"台海危機（台灣 {len(tw_node_ids)} 家企業多點共震）",
            "title_en": f"Taiwan Strait Crisis ({len(tw_node_ids)} TW Entities Co-Shock)",
            "description": f"模擬台灣全體 {len(tw_node_ids)} 家供應鏈關鍵企業（台積電、日月光、欣興、台達電、鴻海、廣達、緯穎等）同時遭遇 80% 產能中斷，採共因子瓶頸 (common_factor) 避免偽獨立重複膨脹。",
            "correlation_mode": "common_factor",
            "duration_days": 90,
            "max_depth": 5,
            "margin_basis": "ttm",
            "triggers": [{"node_id": nid, "shock_magnitude_pct": 80.0} for nid in tw_node_ids],
            "blocked_edges": [],
        },
        {
            "preset_id": "japan_l1_materials_embargo",
            "category": "geopolitical",
            "mode": "multi_shock",
            "title_zh": "日本 L1 關鍵材料與載板禁運",
            "title_en": "Japan L1 Critical Materials & Substrate Embargo",
            "description": "信越、SUMCO、JSR、TOK、Stella Chemifa、Hoya、味之素與 ABF 載板廠揖斐電/新光電氣同時中斷 70%，觸發同次產業矽晶圓/光阻/ABF 備援同時消失效應。",
            "correlation_mode": "common_factor",
            "duration_days": 90,
            "max_depth": 5,
            "margin_basis": "ttm",
            "triggers": [{"node_id": nid, "shock_magnitude_pct": 70.0} for nid in jp_l1_valid],
            "blocked_edges": [],
        },
        {
            "preset_id": "us_nl_jp_china_bis_cutoff",
            "category": "geopolitical",
            "mode": "edge_blocking",
            "title_zh": "美荷日對中 BIS 聯合出口管制（雙邊切邊）",
            "title_en": "US/NL/JP Joint BIS Export-Control Cutoff to China",
            "description": f"雙邊切邊反事實模式：精準切斷美荷日受管制設備/EDA/材料對中芯、長鑫與長電之 {len(bis_blocked_edges)} 條出口邊；美荷日供應商對台積電等非中客戶產能 0% 受損，同步量化中方斷料損失與美荷日出口營收受損。",
            "correlation_mode": "common_factor",
            "duration_days": 90,
            "max_depth": 5,
            "margin_basis": "ttm",
            "triggers": [],
            "blocked_edges": bis_blocked_edges,
        },
        {
            "preset_id": "korea_memory_shock",
            "category": "geopolitical",
            "mode": "multi_shock",
            "title_zh": "韓系記憶體雙巨頭衝擊（三星 + SK 海力士）",
            "title_en": "Korea Dual Memory Shock (Samsung Memory + SK Hynix)",
            "description": "同屬 L7_DRAM_HBM_MEMORY 次產業之三星記憶體與 SK 海力士同時中斷 60%，演示同次產業競爭供應商備援消失之加總衝擊跳升。",
            "correlation_mode": "common_factor",
            "duration_days": 90,
            "max_depth": 5,
            "margin_basis": "ttm",
            "triggers": [{"node_id": nid, "shock_magnitude_pct": 60.0} for nid in kr_memory_valid],
            "blocked_edges": [],
        },
    ]

    demand_presets = [
        {
            "preset_id": "hyperscaler_capex_cut",
            "category": "demand",
            "mode": "demand_shock",
            "title_zh": "四大雲端巨頭集體下修 AI CapEx (-25%)",
            "title_en": "Big-4 Hyperscaler Synchronized AI CapEx Cut (-25%)",
            "description": "Microsoft、Amazon AWS、Google Cloud 與 Meta 同步下修 25% AI 資本支出，並列對照純線性 Leontief 需求拉動與長鞭去庫存/設備 CapEx 加速效應。",
            "duration_days": 90,
            "max_depth": 5,
            "margin_basis": "ttm",
            "bullwhip_lambda": 0.35,
            "capex_accelerator": 1.5,
            "demand_triggers": [{"node_id": nid, "contraction_pct": 25.0} for nid in hyperscaler_valid],
        },
        {
            "preset_id": "apple_consumer_order_cut",
            "category": "demand",
            "mode": "demand_shock",
            "title_zh": "蘋果消費電子終端砍單 (-20%)",
            "title_en": "Apple Consumer Hardware Order Cut (-20%)",
            "description": "Apple 終端硬體訂單下修 20%，沿鴻海/和碩/大立光/Apple Silicon 逆向傳導至台積電、封測、記憶體與上游材料設備，並附單一買方產能轉單外部性說明。",
            "duration_days": 90,
            "max_depth": 5,
            "margin_basis": "ttm",
            "bullwhip_lambda": 0.35,
            "capex_accelerator": 1.5,
            "demand_triggers": [{"node_id": nid, "contraction_pct": 20.0} for nid in apple_valid],
        },
    ]

    return {
        "geopolitical": geopolitical_presets,
        "demand": demand_presets,
        "all": geopolitical_presets + demand_presets,
    }


# ==============================================================================
# Phase 3B Module 3: Portfolio Indirect Single-Source Exposure X-Ray Engine
# ==============================================================================


def _classify_portfolio_hhi(hhi: float) -> str:
    val = float(hhi or 0.0)
    if val >= 5000.0:
        return "MONOPOLY_RISK"
    if val >= 2500.0:
        return "HIGHLY_CONCENTRATED"
    if val >= 1500.0:
        return "MODERATELY_CONCENTRATED"
    return "COMPETITIVE"


def _node_country(nd: Dict[str, Any]) -> str:
    meta = nd.get("metadata") or {}
    return str(nd.get("headquarters_country") or meta.get("country") or "UNKNOWN").strip().upper()


def get_portfolio_presets(db_path: Optional[Path] = None) -> List[Dict[str, Any]]:
    """
    回傳 3 組內建代表性科技投資組合預設範本 (動態對齊資料庫節點名稱、代號與國別)：
    1. us_ai_big3: 美股 AI 核心三巨頭 (表面 100% 美國，透視深層 TW/JP/NL 間接依賴)
    2. phlx_semi_proxy: 費城半導體精選
    3. taiwan_semi_core: 台灣半導體供應鏈核心
    """
    graph = load_supply_graph(db_path=db_path)

    raw_presets = [
        {
            "preset_id": "us_ai_big3",
            "title_zh": "美股 AI 核心三巨頭",
            "title_en": "US AI Core Big 3",
            "description": "帳面 100% 美國本土上市巨頭（NVIDIA 40% / Apple 30% / Microsoft 30%），用於演示表面國別分散假象與深層台灣/日本/荷蘭間接瓶頸穿透曝險。",
            "holdings": [
                {"node_id": "COMP_NVIDIA", "weight_pct": 40.0},
                {"node_id": "COMP_APPLE", "weight_pct": 30.0},
                {"node_id": "COMP_MICROSOFT", "weight_pct": 30.0},
            ],
        },
        {
            "preset_id": "phlx_semi_proxy",
            "title_zh": "費城半導體精選",
            "title_en": "PHLX Semi Proxy (SOX Core)",
            "description": "涵蓋 AI 晶片設計、晶圓代工與微影設備之費半核心配置（NVDA 20% / AVGO 20% / TSMC 15% / AMD 15% / ASML 15% / QCOM 15%），透視上游材料與次系統共同瓶頸。",
            "holdings": [
                {"node_id": "COMP_NVIDIA", "weight_pct": 20.0},
                {"node_id": "COMP_BROADCOM", "weight_pct": 20.0},
                {"node_id": "COMP_TSMC", "weight_pct": 15.0},
                {"node_id": "COMP_AMD", "weight_pct": 15.0},
                {"node_id": "COMP_ASML", "weight_pct": 15.0},
                {"node_id": "COMP_QUALCOMM", "weight_pct": 15.0},
            ],
        },
        {
            "preset_id": "taiwan_semi_core",
            "title_zh": "台灣半導體供應鏈核心",
            "title_en": "Taiwan Semiconductor Supply Chain Core",
            "description": "聚焦台灣晶圓代工、IC 設計、AI 伺服器組裝、封測與電源散熱核心（台積電 45% / 聯發科 20% / 鴻海 15% / 日月光 10% / 台達電 10%），檢視對歐美日設備與材料之隱藏依賴。",
            "holdings": [
                {"node_id": "COMP_TSMC", "weight_pct": 45.0},
                {"node_id": "COMP_MEDIATEK", "weight_pct": 20.0},
                {"node_id": "COMP_FOXCONN", "weight_pct": 15.0},
                {"node_id": "COMP_ASE_GROUP", "weight_pct": 10.0},
                {"node_id": "COMP_DELTA_ELEC", "weight_pct": 10.0},
            ],
        },
    ]

    presets: List[Dict[str, Any]] = []
    for p in raw_presets:
        enriched_holdings: List[Dict[str, Any]] = []
        for h in p["holdings"]:
            nid = h["node_id"]
            if nid not in graph.nodes_data:
                continue
            nd = graph.nodes_data[nid]
            meta = nd.get("metadata") or {}
            enriched_holdings.append(
                {
                    "node_id": nid,
                    "weight_pct": float(h["weight_pct"]),
                    "name_zh": nd["name_zh"],
                    "name_en": nd["name_en"],
                    "short_en": meta.get("short_en", ""),
                    "layer_id": nd["layer_id"],
                    "ticker": nd.get("ticker") or meta.get("ticker"),
                    "headquarters_country": _node_country(nd),
                }
            )
        presets.append(
            {
                "preset_id": p["preset_id"],
                "title_zh": p["title_zh"],
                "title_en": p["title_en"],
                "description": p["description"],
                "holdings": enriched_holdings,
            }
        )
    return presets


def analyze_portfolio_xray(
    holdings: List[Dict[str, Any]],
    shock_magnitude_pct: float = 50.0,
    duration_days: int = 90,
    max_depth: int = 5,
    margin_basis: str = "ttm",
    graph: Optional[SupplyGraphCache] = None,
    t_matrix_bundle: Optional[TransmissionContext] = None,
    db_path: Optional[Path] = None,
) -> Dict[str, Any]:
    """
    投資組合間接單一瓶頸曝險 X 光掃描 (Portfolio Indirect Single-Source Exposure X-Ray)：
    - 嚴格複用 Phase 1/3A 共單調 Ghosh 波前引擎與共享 TransmissionContext（單次 SQLite 讀取，零捏造啟發權重）。
    - 自動正規化持股權重至 sum(w_h) = 1.0，計算持股集中度 HHI。
    - 遍歷全網 101 個上游候選衝擊源 k，精確量化：
        portfolio_weighted_severity_pct = sum_{h in H} w_h * severity(k -> h)  in [0, shock_magnitude_pct]
        indirect_weighted_severity_pct  = sum_{h in H, h != k} w_h * severity(k -> h)
      嚴格分離 hidden_chokepoints (未直接持有且間接加權衝擊 > 0) 與 top_all_risks (含直接持股)。
    - 對全網 11 個總部國別執行 simulate_multi_shock (common_factor) 計算精確帳面國別權重 (Surface) vs.
      穿透國別脆弱度 (Look-Through) 與正規化相對風險份額 (relative_risk_share_pct)。
    """
    if graph is None:
        graph = load_supply_graph(db_path)

    if margin_basis not in ("ttm", "through_the_cycle"):
        raise ValueError(f"不支援之 margin_basis: {margin_basis} (僅允許 'ttm' 或 'through_the_cycle')")

    if not holdings or len(holdings) == 0:
        raise ValueError("holdings 不可為空，須至少包含一檔持股")

    shock_pct_f = float(shock_magnitude_pct)
    if not math.isfinite(shock_pct_f) or shock_pct_f <= 0.0 or shock_pct_f > 100.0:
        raise ValueError("shock_magnitude_pct 必須位於 (0, 100] 區間")

    duration_days = max(1, min(int(duration_days), 365))
    max_depth = max(1, min(int(max_depth), 10))

    # 1. 驗證並正規化持股權重 (sum(w_h) == 1.0，禁止重複與無效節點)
    seen_ids = set()
    raw_weights: List[Tuple[str, float]] = []
    for item in holdings:
        nid = str(item.get("node_id") or "").strip()
        if not nid:
            raise ValueError("持股清單包含空白 node_id")
        if nid in seen_ids:
            raise ValueError(f"持股清單包含重複節點: {nid}")
        if nid not in graph.id_to_idx:
            raise ValueError(f"節點不存在: {nid}")
        raw_w_val = item.get("weight_pct")
        if raw_w_val is None or isinstance(raw_w_val, bool):
            raise ValueError(f"節點 {nid} 權重必須為大於 0 之有限數值")
        try:
            raw_w = float(raw_w_val)
        except (TypeError, ValueError) as exc:
            raise ValueError(f"節點 {nid} 權重必須為大於 0 之有限數值") from exc
        if not math.isfinite(raw_w) or raw_w <= 0.0:
            raise ValueError(f"節點 {nid} 權重必須為大於 0 之有限數值")
        seen_ids.add(nid)
        raw_weights.append((nid, raw_w))

    raw_weight_sum = sum(w for _, w in raw_weights)
    if raw_weight_sum <= 0.0:
        raise ValueError("持股權重總和必須大於 0")

    holding_weight_map: Dict[str, float] = {nid: w / raw_weight_sum for nid, w in raw_weights}
    holding_raw_map: Dict[str, float] = {nid: w for nid, w in raw_weights}

    normalized_holdings: List[Dict[str, Any]] = []
    surface_country_acc: Dict[str, float] = {}
    for nid, raw_w in raw_weights:
        w_h = holding_weight_map[nid]
        w_pct = w_h * 100.0
        nd = graph.nodes_data[nid]
        meta = nd.get("metadata") or {}
        hq_c = _node_country(nd)
        surface_country_acc[hq_c] = surface_country_acc.get(hq_c, 0.0) + w_pct
        normalized_holdings.append(
            {
                "node_id": nid,
                "name_zh": nd["name_zh"],
                "name_en": nd["name_en"],
                "short_en": meta.get("short_en", ""),
                "layer_id": nd["layer_id"],
                "ticker": nd.get("ticker") or meta.get("ticker"),
                "headquarters_country": hq_c,
                "input_weight_pct": round(raw_w, 4),
                "normalized_weight_pct": round(w_pct, 2),
                "weight_fraction": round(w_h, 6),
            }
        )

    portfolio_hhi = round(sum((w * 100.0) ** 2 for w in holding_weight_map.values()), 2)
    portfolio_hhi_tier = _classify_portfolio_hhi(portfolio_hhi)

    # 2. 共用單次建構之稀疏傳導上下文
    if isinstance(t_matrix_bundle, TransmissionContext) and t_matrix_bundle.duration_days == duration_days:
        ctx = t_matrix_bundle
    else:
        ctx = build_transmission_context(graph, duration_days=duration_days)

    # 預索引所有物理單源獨家有向邊 (u -> v)，供嚴格判定 is_single_source_chokepoint
    single_source_pairs = {
        (e["source_node_id"], e["target_node_id"])
        for e in graph.edges
        if e.get("relation_type") in PROPAGATION_RELATION_TYPES and bool(e.get("is_single_source"))
    }

    # 3. 遍歷全網 101 個候選瓶頸節點 k
    all_candidates: List[Dict[str, Any]] = []
    for k_id in graph.node_ids:
        sim = simulate_supply_shock(
            trigger_node_id=k_id,
            shock_magnitude_pct=shock_pct_f,
            max_depth=max_depth,
            duration_days=duration_days,
            margin_basis=margin_basis,
            graph=graph,
            t_matrix_bundle=ctx,
            log_to_db=False,
        )
        aff_by_id = {a["node_id"]: a for a in sim["affected_nodes"]}

        port_sev = 0.0
        ind_sev = 0.0
        port_va = 0.0
        port_op = 0.0
        holding_impacts: List[Dict[str, Any]] = []
        is_single_source_cp = False

        for h_id, w_h in holding_weight_map.items():
            aff = aff_by_id.get(h_id)
            if not aff:
                continue
            sev_pct = float(aff.get("severity_pct") or 0.0)
            if sev_pct <= 0.0:
                continue

            is_direct = h_id == k_id
            w_contrib = w_h * sev_pct
            va_loss_h = float(aff.get("value_added_loss_bil") or 0.0)
            op_loss_h = float(aff.get("operating_profit_loss_bil") or 0.0)
            path = list(aff.get("path") or [k_id, h_id])

            port_sev += w_contrib
            if not is_direct:
                ind_sev += w_contrib
                if len(path) >= 2 and (path[0], path[1]) in single_source_pairs:
                    is_single_source_cp = True
            port_va += w_h * va_loss_h
            port_op += w_h * op_loss_h

            h_nd = graph.nodes_data[h_id]
            h_meta = h_nd.get("metadata") or {}
            holding_impacts.append(
                {
                    "holding_id": h_id,
                    "name_zh": h_nd["name_zh"],
                    "name_en": h_nd["name_en"],
                    "short_en": h_meta.get("short_en", ""),
                    "layer_id": h_nd["layer_id"],
                    "weight_pct": round(w_h * 100.0, 2),
                    "severity_pct": round(sev_pct, 2),
                    "weighted_contribution_pct": round(w_contrib, 3),
                    "depth": int(aff.get("depth") or 0),
                    "bottleneck_path": path,
                    "is_direct_holding": is_direct,
                    "value_added_loss_bil": round(va_loss_h, 3),
                    "operating_profit_loss_bil": round(op_loss_h, 3),
                }
            )

        if not holding_impacts:
            continue

        holding_impacts.sort(
            key=lambda x: (x["weighted_contribution_pct"], x["severity_pct"], x["holding_id"]),
            reverse=True,
        )

        k_nd = graph.nodes_data[k_id]
        k_meta = k_nd.get("metadata") or {}
        clamped_port_sev = round(min(max(port_sev, 0.0), shock_pct_f), 3)
        clamped_ind_sev = round(min(max(ind_sev, 0.0), shock_pct_f), 3)
        is_direct_holding = k_id in holding_weight_map

        all_candidates.append(
            {
                "node_id": k_id,
                "name_zh": k_nd["name_zh"],
                "name_en": k_nd["name_en"],
                "short_en": k_meta.get("short_en", ""),
                "layer_id": k_nd["layer_id"],
                "entity_scope": k_nd.get("entity_scope") or "CONSOLIDATED",
                "ticker": k_nd.get("ticker") or k_meta.get("ticker"),
                "headquarters_country": _node_country(k_nd),
                "elasticity_score": k_nd.get("elasticity_score"),
                "global_market_share_pct": k_nd.get("global_market_share_pct"),
                "is_direct_holding": is_direct_holding,
                "direct_holding_weight_pct": round(holding_weight_map.get(k_id, 0.0) * 100.0, 2),
                "is_single_source_chokepoint": is_single_source_cp,
                "portfolio_weighted_severity_pct": clamped_port_sev,
                "indirect_weighted_severity_pct": clamped_ind_sev,
                "affected_holdings_count": len(holding_impacts),
                "indirect_affected_holdings_count": sum(
                    1 for x in holding_impacts if not x["is_direct_holding"]
                ),
                "portfolio_weighted_va_loss_bil": round(port_va, 3),
                "portfolio_weighted_op_loss_bil": round(port_op, 3),
                "systemic_spillover_va_loss_bil": sim["spillover_value_added_loss_bil"],
                "holding_impacts": holding_impacts,
            }
        )

    hidden_chokepoints = [
        c
        for c in all_candidates
        if (not c["is_direct_holding"]) and c["indirect_weighted_severity_pct"] > 0.0
    ]
    hidden_chokepoints.sort(
        key=lambda x: (
            x["indirect_weighted_severity_pct"],
            x["affected_holdings_count"],
            x["portfolio_weighted_va_loss_bil"],
            x["node_id"],
        ),
        reverse=True,
    )

    top_all_risks = [c for c in all_candidates if c["portfolio_weighted_severity_pct"] > 0.0]
    top_all_risks.sort(
        key=lambda x: (
            x["portfolio_weighted_severity_pct"],
            x["affected_holdings_count"],
            x["portfolio_weighted_va_loss_bil"],
            x["node_id"],
        ),
        reverse=True,
    )

    # 4. 帳面國別權重 (Surface) vs. 計量穿透國別曝險 (Look-Through via simulate_multi_shock common_factor)
    nodes_by_country: Dict[str, List[str]] = {}
    for nid, nd in graph.nodes_data.items():
        c_code = _node_country(nd)
        nodes_by_country.setdefault(c_code, []).append(nid)

    surface_country_exposure = [
        {
            "country": c_code,
            "weight_pct": round(w_pct, 2),
            "holding_count": sum(
                1 for h in normalized_holdings if h["headquarters_country"] == c_code
            ),
        }
        for c_code, w_pct in sorted(
            surface_country_acc.items(), key=lambda kv: (-kv[1], kv[0])
        )
    ]

    lookthrough_rows: List[Dict[str, Any]] = []
    for c_code in sorted(nodes_by_country.keys()):
        c_nodes = sorted(nodes_by_country[c_code])
        csim = simulate_multi_shock(
            triggers=[{"node_id": nid, "shock_magnitude_pct": shock_pct_f} for nid in c_nodes],
            blocked_edges=[],
            duration_days=duration_days,
            max_depth=max_depth,
            margin_basis=margin_basis,
            correlation_mode="common_factor",
            graph=graph,
            t_matrix_bundle=ctx,
            log_to_db=False,
        )
        c_aff_map = {a["node_id"]: a for a in csim["affected_nodes"]}

        c_port_sev = 0.0
        c_ind_sev = 0.0
        c_dir_sev = 0.0
        c_aff_count = 0
        c_ind_count = 0

        for h_id, w_h in holding_weight_map.items():
            aff = c_aff_map.get(h_id)
            if not aff:
                continue
            sev_pct = float(aff.get("severity_pct") or 0.0)
            if sev_pct <= 0.0:
                continue
            c_aff_count += 1
            contrib = w_h * sev_pct
            c_port_sev += contrib
            h_country = _node_country(graph.nodes_data[h_id])
            if h_country == c_code:
                c_dir_sev += contrib
            else:
                c_ind_sev += contrib
                c_ind_count += 1

        lookthrough_rows.append(
            {
                "country": c_code,
                "country_node_count": len(c_nodes),
                "surface_weight_pct": round(surface_country_acc.get(c_code, 0.0), 2),
                "portfolio_weighted_severity_pct": round(min(max(c_port_sev, 0.0), shock_pct_f), 3),
                "direct_weighted_severity_pct": round(min(max(c_dir_sev, 0.0), shock_pct_f), 3),
                "indirect_weighted_severity_pct": round(min(max(c_ind_sev, 0.0), shock_pct_f), 3),
                "affected_holdings_count": c_aff_count,
                "indirect_affected_holdings_count": c_ind_count,
                "relative_risk_share_pct": 0.0,
            }
        )

    total_lt_sev = sum(r["portfolio_weighted_severity_pct"] for r in lookthrough_rows)
    if total_lt_sev > 1e-9:
        for r in lookthrough_rows:
            r["relative_risk_share_pct"] = round(
                (r["portfolio_weighted_severity_pct"] / total_lt_sev) * 100.0, 2
            )

    lookthrough_rows.sort(
        key=lambda x: (
            x["portfolio_weighted_severity_pct"],
            x["indirect_weighted_severity_pct"],
            x["surface_weight_pct"],
            x["country"],
        ),
        reverse=True,
    )

    return {
        "parameters": {
            "shock_magnitude_pct": round(shock_pct_f, 2),
            "duration_days": duration_days,
            "max_depth": max_depth,
            "margin_basis": margin_basis,
            "raw_weight_sum_pct": round(raw_weight_sum, 4),
            "was_weight_normalized": abs(raw_weight_sum - 100.0) > 1e-4,
        },
        "holdings": normalized_holdings,
        "summary": {
            "holdings_count": len(normalized_holdings),
            "portfolio_hhi": portfolio_hhi,
            "portfolio_hhi_tier": portfolio_hhi_tier,
            "hidden_chokepoints_count": len(hidden_chokepoints),
            "single_source_hidden_count": sum(
                1 for c in hidden_chokepoints if c["is_single_source_chokepoint"]
            ),
            "top_hidden_chokepoint": hidden_chokepoints[0]["node_id"] if hidden_chokepoints else None,
            "top_hidden_chokepoint_name_zh": hidden_chokepoints[0]["name_zh"] if hidden_chokepoints else None,
            "top_hidden_indirect_severity_pct": (
                hidden_chokepoints[0]["indirect_weighted_severity_pct"] if hidden_chokepoints else 0.0
            ),
            "surface_countries_count": len(surface_country_exposure),
            "lookthrough_exposed_countries_count": sum(
                1 for c in lookthrough_rows if c["portfolio_weighted_severity_pct"] > 0.0
            ),
        },
        "portfolio_hhi": portfolio_hhi,
        "portfolio_hhi_tier": portfolio_hhi_tier,
        "surface_country_exposure": surface_country_exposure,
        "lookthrough_country_exposure": lookthrough_rows,
        "hidden_chokepoints": hidden_chokepoints,
        "top_all_risks": top_all_risks,
    }


# ==============================================================================
# Phase 3B Module 4: Persisted Simulation History Queries (shock_simulation_logs)
# ==============================================================================


def _parse_history_breakdown(raw: Any) -> Dict[str, Any]:
    if isinstance(raw, dict):
        return raw
    if isinstance(raw, list):
        return {"schema_version": 1, "nodes": raw, "totals": {}, "request_params": {}}
    if isinstance(raw, str):
        try:
            parsed = json.loads(raw)
            if isinstance(parsed, dict):
                return parsed
            if isinstance(parsed, list):
                return {"schema_version": 1, "nodes": parsed, "totals": {}, "request_params": {}}
        except Exception:
            pass
    return {"schema_version": 0, "nodes": [], "totals": {}, "request_params": {}}


def list_simulation_history(
    limit: int = 25,
    scenario_type: Optional[str] = None,
    margin_basis: Optional[str] = None,
    db_path: Optional[Path] = None,
) -> Dict[str, Any]:
    """查詢最近持久化模擬紀錄 (依 simulation_id DESC 最新優先)，含雙語觸發名稱與核心 KPI"""
    safe_limit = max(1, min(int(limit), 100))
    conn: Optional[sqlite3.Connection] = None
    try:
        conn = get_db_connection(db_path)
        cursor = conn.cursor()

        clauses: List[str] = []
        params: List[Any] = []
        if scenario_type:
            clauses.append("s.scenario_type = ?")
            params.append(scenario_type)
        if margin_basis:
            clauses.append("s.margin_basis = ?")
            params.append(margin_basis)

        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        total_matching = int(
            cursor.execute(
                f"SELECT count(*) FROM shock_simulation_logs s {where_sql}",
                params,
            ).fetchone()[0]
        )

        cursor.execute(
            f"""
            SELECT
                s.simulation_id,
                s.scenario_type,
                s.margin_basis,
                s.scenario_label,
                s.shock_trigger_node,
                s.shock_magnitude_pct,
                s.duration_days,
                s.propagation_depth,
                s.total_estimated_impact_usd_bil,
                s.total_operating_profit_loss_usd_bil,
                s.result_breakdown,
                s.executed_at,
                n.name_zh AS trigger_name_zh,
                n.name_en AS trigger_name_en,
                n.layer_id AS trigger_layer_id,
                n.metadata AS trigger_metadata
            FROM shock_simulation_logs s
            LEFT JOIN nodes n ON s.shock_trigger_node = n.node_id
            {where_sql}
            ORDER BY s.simulation_id DESC
            LIMIT ?
            """,
            params + [safe_limit],
        )

        items: List[Dict[str, Any]] = []
        for row in cursor.fetchall():
            r = dict(row)
            meta = {}
            raw_meta = r.pop("trigger_metadata", None)
            if isinstance(raw_meta, str):
                try:
                    meta = json.loads(raw_meta)
                except Exception:
                    meta = {}
            elif isinstance(raw_meta, dict):
                meta = raw_meta

            bd = _parse_history_breakdown(r.pop("result_breakdown", None))
            totals = bd.get("totals") if isinstance(bd.get("totals"), dict) else {}
            req_params = bd.get("request_params") if isinstance(bd.get("request_params"), dict) else {}
            nodes_list = bd.get("nodes") if isinstance(bd.get("nodes"), list) else []

            affected_count = int(
                bd.get("affected_count")
                if bd.get("affected_count") is not None
                else totals.get("affected_count", len(nodes_list))
            )

            rev_risk_val = totals.get("total_revenue_at_risk_bil")
            if rev_risk_val is None:
                rev_risk_val = totals.get("total_bullwhip_revenue_loss_bil")
            if rev_risk_val is None and nodes_list:
                rev_risk_val = round(
                    sum(
                        float(
                            n.get("revenue_at_risk_bil")
                            or n.get("bullwhip_revenue_loss_bil")
                            or 0.0
                        )
                        for n in nodes_list
                        if isinstance(n, dict)
                    ),
                    2,
                )

            items.append(
                {
                    "simulation_id": int(r["simulation_id"]),
                    "scenario_type": r["scenario_type"] or "SINGLE_SUPPLY",
                    "margin_basis": r["margin_basis"] or "ttm",
                    "scenario_label": r["scenario_label"],
                    "shock_trigger_node": r["shock_trigger_node"],
                    "trigger_name_zh": r["trigger_name_zh"],
                    "trigger_name_en": r["trigger_name_en"],
                    "trigger_short_en": meta.get("short_en", "") if meta else "",
                    "trigger_layer_id": r["trigger_layer_id"],
                    "shock_magnitude_pct": float(r["shock_magnitude_pct"] or 0.0),
                    "duration_days": int(r["duration_days"] or 90),
                    "propagation_depth": int(r["propagation_depth"] or 0),
                    "affected_count": affected_count,
                    "total_value_added_loss_bil": float(r["total_estimated_impact_usd_bil"] or 0.0),
                    "total_operating_profit_loss_bil": float(r["total_operating_profit_loss_usd_bil"] or 0.0),
                    "total_revenue_at_risk_bil": float(rev_risk_val or 0.0),
                    "total_linear_va_loss_bil": totals.get("total_linear_va_loss_bil"),
                    "total_bullwhip_va_loss_bil": totals.get("total_bullwhip_va_loss_bil"),
                    "total_exporter_revenue_foregone_bil": totals.get("total_exporter_revenue_foregone_bil"),
                    "trigger_count": totals.get("trigger_count"),
                    "blocked_edge_count": totals.get("blocked_edge_count"),
                    "correlation_mode": req_params.get("correlation_mode"),
                    "has_replay_payload": isinstance(bd.get("simulation_result"), dict),
                    "request_params": req_params,
                    "executed_at": r["executed_at"],
                }
            )

        return {
            "data": items,
            "summary": {
                "count": len(items),
                "total_matching": total_matching,
                "limit": safe_limit,
            },
        }
    finally:
        if conn is not None:
            conn.close()


def get_simulation_history_detail(
    simulation_id: int,
    db_path: Optional[Path] = None,
) -> Optional[Dict[str, Any]]:
    """依 simulation_id 取得單筆完整模擬快照與結構化 result_breakdown（供畫布重播與情境 A/B 對照）"""
    conn: Optional[sqlite3.Connection] = None
    try:
        conn = get_db_connection(db_path)
        cursor = conn.cursor()
        cursor.execute(
            """
            SELECT
                s.simulation_id,
                s.scenario_type,
                s.margin_basis,
                s.scenario_label,
                s.shock_trigger_node,
                s.shock_magnitude_pct,
                s.duration_days,
                s.propagation_depth,
                s.total_estimated_impact_usd_bil,
                s.total_operating_profit_loss_usd_bil,
                s.result_breakdown,
                s.executed_at,
                n.name_zh AS trigger_name_zh,
                n.name_en AS trigger_name_en,
                n.layer_id AS trigger_layer_id,
                n.metadata AS trigger_metadata
            FROM shock_simulation_logs s
            LEFT JOIN nodes n ON s.shock_trigger_node = n.node_id
            WHERE s.simulation_id = ?
            """,
            (int(simulation_id),),
        )
        row = cursor.fetchone()
        if not row:
            return None

        r = dict(row)
        meta = {}
        raw_meta = r.pop("trigger_metadata", None)
        if isinstance(raw_meta, str):
            try:
                meta = json.loads(raw_meta)
            except Exception:
                meta = {}
        elif isinstance(raw_meta, dict):
            meta = raw_meta

        bd = _parse_history_breakdown(r.pop("result_breakdown", None))
        return {
            "simulation_id": int(r["simulation_id"]),
            "scenario_type": r["scenario_type"] or "SINGLE_SUPPLY",
            "margin_basis": r["margin_basis"] or "ttm",
            "scenario_label": r["scenario_label"],
            "shock_trigger_node": r["shock_trigger_node"],
            "trigger_name_zh": r["trigger_name_zh"],
            "trigger_name_en": r["trigger_name_en"],
            "trigger_short_en": meta.get("short_en", "") if meta else "",
            "trigger_layer_id": r["trigger_layer_id"],
            "shock_magnitude_pct": float(r["shock_magnitude_pct"] or 0.0),
            "duration_days": int(r["duration_days"] or 90),
            "propagation_depth": int(r["propagation_depth"] or 0),
            "total_value_added_loss_bil": float(r["total_estimated_impact_usd_bil"] or 0.0),
            "total_operating_profit_loss_bil": float(r["total_operating_profit_loss_usd_bil"] or 0.0),
            "executed_at": r["executed_at"],
            "result_breakdown": bd,
        }
    finally:
        if conn is not None:
            conn.close()


def delete_simulation_history(
    simulation_id: int,
    db_path: Optional[Path] = None,
) -> bool:
    """刪除指定 simulation_id 之歷史紀錄；成功回傳 True，不存在回傳 False"""
    conn: Optional[sqlite3.Connection] = None
    try:
        conn = get_db_connection(db_path)
        cursor = conn.cursor()
        cursor.execute(
            "DELETE FROM shock_simulation_logs WHERE simulation_id = ?",
            (int(simulation_id),),
        )
        conn.commit()
        return cursor.rowcount > 0
    finally:
        if conn is not None:
            conn.close()
