"""
供應鏈衝擊傳導與系統性風險分析引擎 (Econometric Ghosh + O-Ring + Inventory Buffer Engine)
=======================================================================================
基於：
1. Ghosh 供給驅動投入產出架構 (Supply-Driven Input-Output Matrix) 與譜半徑 (Spectral Radius) 穩定性檢驗
2. 嚴格有界單邊傳導係數 tau_ij in [0, 1]：結合技術依賴權重、CES 替代彈性與存貨緩衝衰減 phi(T_shock, DIO_j, L_ij)
3. O-Ring 機率獨立瓶頸合成 1 - prod(1 - s_i * tau_ij)，確保 0 <= severity_pct <= 100 且永無單邊超額放大
4. 無偏附加價值風險值 (Value-Added at Risk, VAaR) 與營業利益風險值 (Operating Profit at Risk, OPaR)，
   並以 entity_scope / segment_revenue_ratio 嚴格隔離多角化集團與內部部門 (如 COMP_APPLE_SILICON)，杜絕重複計算。
"""

from __future__ import annotations

import json
import logging
import sqlite3
from collections import deque
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
from scipy import sparse

logger = logging.getLogger(__name__)

BASE_DIR = Path(__file__).resolve().parent.parent.parent
DB_PATH = BASE_DIR / "atlas.db"

# 納入物理/技術衝擊傳導之有向邊類型 (全數已正規化為 上游供給者 -> 下游需求者)
PROPAGATION_RELATION_TYPES = ("SUPPLIES_TO", "LICENSES_TO", "CO_DEVELOPS")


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
                c.inventory_days, c.capex_intensity_pct,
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
                   dependency_weight, lead_time_days, revenue_exposure_pct, is_single_source
            FROM edges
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


def compute_edge_transmission(
    dependency_weight: float,
    supplier_elasticity: float,
    is_single_source: bool,
    duration_days: int,
    buyer_dio: float,
    lead_time_days: int,
) -> Tuple[float, float]:
    """
    計算嚴格有界之單邊有效傳導係數 tau_ij in [0, 1] 與存貨緩衝係數 phi in [0.15, 1.0]:
        rigidity = 1.0 - 0.6 * elasticity_i * (0 if is_single_source else 1)
        phi      = clip(T_shock / max(DIO_j + 0.25 * lead_time_ij, 1.0), 0.15, 1.0)
        tau_ij   = clip(dependency_weight * rigidity * phi, 0.0, 1.0)
    注意：elasticity_i 取上游供給者 i 之替代彈性 (0=絕對壟斷不可替代, 1=高度可替換)，
          DIO_j 取下游採購方 j 之存貨週轉天數緩衝。
    """
    dep = float(np.clip(dependency_weight, 0.0, 1.0))
    elas = float(np.clip(supplier_elasticity, 0.0, 1.0))
    rigidity = 1.0 if is_single_source else (1.0 - 0.6 * elas)

    dio_j = max(float(buyer_dio), 0.0)
    lt = max(float(lead_time_days), 0.0)
    buffer_days = max(dio_j + 0.25 * lt, 1.0)
    phi = float(np.clip(float(duration_days) / buffer_days, 0.15, 1.0))

    tau = float(np.clip(dep * rigidity * phi, 0.0, 1.0))
    return tau, phi


def build_transmission_matrix(
    graph: SupplyGraphCache,
    duration_days: int,
) -> Tuple[sparse.csr_matrix, Dict[int, List[Tuple[int, float, int]]], float]:
    """
    建構 scipy.sparse 有界傳導矩陣 T (T[target_idx, source_idx] = tau_ij) 並計算譜半徑 rho(T)。
    """
    n = len(graph.node_ids)
    # 處理同對節點間若有多條邊時，以獨立生存機率合成有效 tau
    pair_survival: Dict[Tuple[int, int], float] = {}
    pair_min_lt: Dict[Tuple[int, int], int] = {}

    for e in graph.edges:
        if e.get("relation_type") not in PROPAGATION_RELATION_TYPES:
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
        lt = int(e["lead_time_days"] if e.get("lead_time_days") is not None else 30)

        tau, _ = compute_edge_transmission(
            dependency_weight=dep_w,
            supplier_elasticity=sup_elas,
            is_single_source=is_single,
            duration_days=duration_days,
            buyer_dio=buyer_dio,
            lead_time_days=lt,
        )
        if tau <= 0.0:
            continue

        s_idx = graph.id_to_idx[src_id]
        t_idx = graph.id_to_idx[tgt_id]
        key = (t_idx, s_idx)
        pair_survival[key] = pair_survival.get(key, 1.0) * (1.0 - tau)
        pair_min_lt[key] = min(pair_min_lt.get(key, lt), lt)

    rows: List[int] = []
    cols: List[int] = []
    vals: List[float] = []
    adj_out: Dict[int, List[Tuple[int, float, int]]] = {}

    for (t_idx, s_idx), surv in pair_survival.items():
        tau = float(np.clip(1.0 - surv, 0.0, 1.0))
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

    # 譜半徑檢驗 rho(T) = max |lambda_i(T)|
    if t_mat.nnz == 0:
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

    return t_mat, adj_out, round(spectral_radius, 6)


def _trace_shortest_paths_and_lead_times(
    trigger_idx: int,
    adj_out: Dict[int, List[Tuple[int, float, int]]],
    max_depth: int,
    node_ids: List[str],
) -> Tuple[Dict[int, int], Dict[int, int], Dict[int, List[str]]]:
    """
    透過 BFS 計算衝擊波自觸發節點出發之最小傳導階數 (Tier Depth)、代表傳導路徑與累積交期延遲。
    """
    depths: Dict[int, int] = {trigger_idx: 0}
    cum_lt: Dict[int, int] = {trigger_idx: 0}
    paths: Dict[int, List[str]] = {trigger_idx: [node_ids[trigger_idx]]}

    q = deque([trigger_idx])
    while q:
        u = q.popleft()
        d_u = depths[u]
        if d_u >= max_depth:
            continue
        for v, _tau, lt in sorted(adj_out.get(u, []), key=lambda x: x[1], reverse=True):
            if v not in depths:
                depths[v] = d_u + 1
                cum_lt[v] = cum_lt[u] + lt
                paths[v] = paths[u] + [node_ids[v]]
                q.append(v)

    return depths, cum_lt, paths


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


def simulate_supply_shock(
    trigger_node_id: str,
    shock_magnitude_pct: float,
    max_depth: int = 5,
    duration_days: int = 90,
    graph: Optional[SupplyGraphCache] = None,
    t_matrix_bundle: Optional[Tuple[sparse.csr_matrix, Dict[int, List[Tuple[int, float, int]]], float]] = None,
    log_to_db: bool = True,
    db_path: Optional[Path] = None,
) -> Dict[str, Any]:
    """
    執行單點外生斷鏈衝擊傳導模擬 (Ghosh + Inventory Buffer + O-Ring Bottleneck + Unbiased VAaR)
    :param trigger_node_id: 外生衝擊源節點 ID (e.g. 'COMP_TSMC')
    :param shock_magnitude_pct: 產能中斷幅度 (0.0 ~ 100.0)
    :param max_depth: 最大傳導階數 (預設 5 階，精確限制路徑長度 <= max_depth)
    :param duration_days: 斷鏈持續天數 T_shock (預設 90 天，支援 1 ~ 365)
    :param graph: 可選之預載圖譜快取 (供 Systemic Risk 批次計算複用)
    :param t_matrix_bundle: 可選之預先建構傳導矩陣與鄰接表
    :param log_to_db: 是否將結果寫入 shock_simulation_logs (預設 True)
    """
    if graph is None:
        graph = load_supply_graph(db_path)

    if trigger_node_id not in graph.id_to_idx:
        raise ValueError(f"節點不存在: {trigger_node_id}")

    max_depth = max(0, int(max_depth))
    duration_days = max(1, min(int(duration_days), 365))
    shock_pct_clamped = float(np.clip(shock_magnitude_pct, 0.0, 100.0))
    s0 = shock_pct_clamped / 100.0

    if t_matrix_bundle is None:
        t_mat, adj_out, spectral_radius = build_transmission_matrix(graph, duration_days)
    else:
        t_mat, adj_out, spectral_radius = t_matrix_bundle

    n = len(graph.node_ids)
    trigger_idx = graph.id_to_idx[trigger_node_id]

    depths, cum_lt, paths = _trace_shortest_paths_and_lead_times(
        trigger_idx=trigger_idx,
        adj_out=adj_out,
        max_depth=max_depth,
        node_ids=graph.node_ids,
    )

    # 精確階數同步波前 (Wave-front) O-Ring 瓶頸合成 + 單一來源共單調上界 (Comonotonic Cap):
    #   s_j^(t) = min(s0, 1 - prod_i (1 - s_i^(t-1) * tau_ij)), t = 1..max_depth
    # 嚴格保證：
    #   1. 僅長度 <= max_depth 之路徑參與傳導 (杜絕 k+1 階路徑滲漏至 depth<=k 節點)
    #   2. 0 <= s_j <= s0 <= 1 (杜絕同一外生衝擊在菱形路徑上因誤設獨立性而超額放大逾 s0)
    #   3. 對有環圖在 max_depth 步內單調收斂且永不發散
    t_coo = t_mat.tocoo()
    rows = t_coo.row
    cols = t_coo.col
    taus = t_coo.data

    s = np.zeros(n, dtype=np.float64)
    s[trigger_idx] = s0

    for _ in range(max_depth):
        if taus.size == 0 or s0 <= 0.0:
            break
        edge_impacts = s[cols] * taus
        # 處理精確 1.0 的極端完全斷鏈邊
        exact_full = edge_impacts >= (1.0 - 1e-12)
        safe_impacts = np.where(exact_full, 0.0, np.clip(edge_impacts, 0.0, 1.0 - 1e-12))
        log_surv = np.log1p(-safe_impacts)
        node_log_surv = np.bincount(rows, weights=log_surv, minlength=n)
        s_next = 1.0 - np.exp(node_log_surv)

        if np.any(exact_full):
            full_targets = np.unique(rows[exact_full])
            s_next[full_targets] = 1.0

        # Fréchet-Hoeffding 單一外生衝擊共單調上界：單點中斷 s0 不可能令下游承受超過 s0 之產能受損
        s_next = np.minimum(s_next, s0)
        s_next[trigger_idx] = s0
        s_next = np.clip(s_next, 0.0, 1.0)

        diff = float(np.max(np.abs(s_next - s)))
        s = s_next
        if diff < 1e-7:
            break

    # Ghosh 線性乘數總和診斷 (僅當譜半徑 rho(T) < 1 時存在收斂 Neumann 級數 (I - T)^{-1})
    is_ghosh_convergent = bool(spectral_radius < 0.999)
    ghosh_linear_multiplier: Optional[float]
    if t_mat.nnz == 0:
        ghosh_linear_multiplier = 1.0
    elif is_ghosh_convergent:
        try:
            e_k = np.zeros(n, dtype=np.float64)
            e_k[trigger_idx] = 1.0
            ghosh_vec = np.linalg.solve(np.eye(n) - t_mat.toarray(), e_k)
            ghosh_linear_multiplier = round(float(np.sum(ghosh_vec)), 4)
        except Exception:
            is_ghosh_convergent = False
            ghosh_linear_multiplier = None
    else:
        ghosh_linear_multiplier = None

    # 彙整受衝擊節點並計算無偏附加價值風險值 (VAaR) 與營業利益風險值 (OPaR)
    affected_nodes: List[Dict[str, Any]] = []
    total_va_loss_bil = 0.0
    total_op_loss_bil = 0.0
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
        gm_pct = float(nd["gross_margin_pct"] if nd.get("gross_margin_pct") is not None else 0.0)
        om_pct = float(nd["operating_margin_pct"] if nd.get("operating_margin_pct") is not None else 0.0)
        dio = float(nd["inventory_days"] if nd.get("inventory_days") is not None else 0.0)
        mcap = float(
            nd["market_cap_usd_bil"]
            if nd.get("market_cap_usd_bil") is not None
            else (meta.get("market_cap_bil") or 0.0)
        )

        # 嚴格範疇隔離：INTERNAL_DIVISION (如 COMP_APPLE_SILICON) 不重複計入附加價值損失
        if entity_scope == "INTERNAL_DIVISION" or seg_ratio <= 0.0:
            effective_seg_rev = 0.0
            va_loss = 0.0
            op_loss = 0.0
        else:
            effective_seg_rev = ann_rev * seg_ratio
            va_annual = effective_seg_rev * (max(gm_pct, 0.0) / 100.0)
            op_annual = effective_seg_rev * (max(om_pct, 0.0) / 100.0)
            va_loss = va_annual * time_fraction * (float(s[idx]))
            op_loss = op_annual * time_fraction * (float(s[idx]))

        total_va_loss_bil += va_loss
        total_op_loss_bil += op_loss

        affected_nodes.append(
            {
                "node_id": nid,
                "name_zh": nd["name_zh"],
                "name_en": nd["name_en"],
                "short_en": meta.get("short_en", ""),
                "layer_id": nd["layer_id"],
                "severity_pct": sev_pct,
                "depth": depths.get(idx, 0),
                "cumulative_lead_time_days": cum_lt.get(idx, 0),
                "is_trigger": is_trigger,
                "path": paths.get(idx, [trigger_node_id, nid]),
                "entity_scope": entity_scope,
                "segment_revenue_ratio": seg_ratio,
                "annual_revenue_usd_bil": round(ann_rev, 2),
                "effective_segment_revenue_bil": round(effective_seg_rev, 2),
                "gross_margin_pct": round(gm_pct, 2),
                "operating_margin_pct": round(om_pct, 2),
                "inventory_days": round(dio, 1),
                "market_cap_bil": round(mcap, 2),
                "value_added_loss_bil": round(va_loss, 3),
                "operating_profit_loss_bil": round(op_loss, 3),
                "est_value_loss_bil": round(va_loss, 3),  # Backward-compatible alias
                "metadata": meta,
            }
        )

    affected_nodes.sort(key=lambda x: (x["is_trigger"], x["severity_pct"], x["value_added_loss_bil"]), reverse=True)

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
                "value_added_loss_bil": 0.0,
            }
        layer_summary[lid]["count"] += 1
        layer_summary[lid]["total_severity"] += item["severity_pct"]
        layer_summary[lid]["value_added_loss_bil"] += item["value_added_loss_bil"]

    for s_obj in layer_summary.values():
        s_obj["avg_severity_pct"] = round(s_obj["total_severity"] / s_obj["count"], 2)
        s_obj["value_added_loss_bil"] = round(s_obj["value_added_loss_bil"], 3)

    result = {
        "trigger_node": graph.nodes_data[trigger_node_id],
        "shock_magnitude_pct": shock_pct_clamped,
        "duration_days": duration_days,
        "spectral_radius": spectral_radius,
        "is_ghosh_convergent": is_ghosh_convergent,
        "ghosh_linear_multiplier": ghosh_linear_multiplier,
        "affected_count": len(affected_nodes),
        "total_value_added_loss_bil": round(total_va_loss_bil, 2),
        "total_operating_profit_loss_bil": round(total_op_loss_bil, 2),
        "total_estimated_value_loss_bil": round(total_va_loss_bil, 2),  # Backward-compatible field
        "max_propagation_depth": max(x["depth"] for x in affected_nodes),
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
    db_path: Optional[Path] = None,
) -> List[Dict[str, Any]]:
    """
    計算全網 70 節點之「系統性風險脆弱度排行」(Systemic Risk Ranking)
    優化：單次載入 SQLite 圖譜與傳導矩陣 (O(1) DB 讀取)，消除原本 71 次 N+1 資料庫開啟。
    """
    graph = load_supply_graph(db_path)
    t_bundle = build_transmission_matrix(graph, duration_days=duration_days)

    risk_rankings: List[Dict[str, Any]] = []
    for nid in graph.node_ids:
        nd = graph.nodes_data[nid]
        meta = nd.get("metadata") or {}
        res = simulate_supply_shock(
            trigger_node_id=nid,
            shock_magnitude_pct=shock_magnitude_pct,
            max_depth=max_depth,
            duration_days=duration_days,
            graph=graph,
            t_matrix_bundle=t_bundle,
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
                "downstream_affected_count": res["affected_count"] - 1,
                "systemic_value_added_loss_bil": res["total_value_added_loss_bil"],
                "systemic_operating_profit_loss_bil": res["total_operating_profit_loss_bil"],
                "systemic_value_loss_bil": res["total_value_added_loss_bil"],  # Backward-compatible field
                "ghosh_linear_multiplier": res["ghosh_linear_multiplier"],
                "max_depth": res["max_propagation_depth"],
            }
        )

    risk_rankings.sort(
        key=lambda x: (x["systemic_value_added_loss_bil"], x["downstream_affected_count"]),
        reverse=True,
    )
    return risk_rankings
