"""
FastAPI 主應用程式入口 (Backend Main Entrypoint)
全球科技硬體與半導體供應鏈全景圖譜分析 API (Single Source of Truth + Channel-Aware Comonotonic Ghosh Engine)
"""

import json
import sqlite3
from pathlib import Path
from typing import Any, Dict, List, Literal, Optional

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from app.core.simulation import calculate_systemic_risk_index, simulate_supply_shock

BASE_DIR = Path(__file__).resolve().parent
DB_PATH = BASE_DIR / "atlas.db"

app = FastAPI(
    title="Tech Supply Chain Atlas API",
    description="全球科技硬體與半導體 8 大層級供應鏈圖譜、自動化 4Q GAAP TTM 財報單一真相庫與共單調 Ghosh 計量衝擊分析引擎",
    version="2.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# 動態計算次產業平均營業利益率 SQL 子查詢 (優先採非內部隔離實體之部門/合併有效營益率)
LIVE_SUBSECTOR_MARGIN_SQL = """
    ROUND(
        COALESCE(
            (
                SELECT AVG(COALESCE(c2.segment_operating_margin_pct, c2.operating_margin_pct))
                FROM nodes n2
                JOIN companies c2 ON n2.company_id = c2.company_id
                WHERE n2.subsector_id = s.subsector_id
                  AND c2.entity_scope != 'INTERNAL_DIVISION'
                  AND COALESCE(c2.segment_operating_margin_pct, c2.operating_margin_pct) IS NOT NULL
            ),
            (
                SELECT AVG(COALESCE(c2.segment_operating_margin_pct, c2.operating_margin_pct))
                FROM nodes n2
                JOIN companies c2 ON n2.company_id = c2.company_id
                WHERE n2.subsector_id = s.subsector_id
                  AND COALESCE(c2.segment_operating_margin_pct, c2.operating_margin_pct) IS NOT NULL
            ),
            s.avg_margin_pct,
            0.0
        ),
        2
    )
"""


def get_db() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA journal_mode = WAL;")
    conn.execute("PRAGMA busy_timeout = 5000;")
    return conn


def _parse_json_safe(raw: Any, default: Any = None) -> Any:
    if raw is None:
        return default
    if isinstance(raw, (dict, list)):
        return raw
    if isinstance(raw, str):
        try:
            return json.loads(raw)
        except Exception:
            return default
    return default


def _split_chokepoints(raw: Optional[str]) -> list:
    if not raw:
        return []
    return [item.strip() for item in str(raw).split(";") if item.strip()]


def _classify_hhi(hhi: Optional[float]) -> str:
    val = float(hhi or 0.0)
    if val >= 5000.0:
        return "MONOPOLY_RISK"
    if val >= 2500.0:
        return "HIGHLY_CONCENTRATED"
    if val >= 1500.0:
        return "MODERATELY_CONCENTRATED"
    return "COMPETITIVE"


def _build_node_payload(
    row: sqlite3.Row,
    financial_history: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    r = dict(row)
    meta = _parse_json_safe(r.get("metadata"), default={}) or {}
    hcc = _parse_json_safe(r.get("high_concentration_customer_json"), default=None)

    subsector: Optional[Dict[str, Any]] = None
    if r.get("subsector_id") is not None and r.get("subsector_code"):
        hhi_val = float(r["subsector_hhi_index"] or 0.0)
        desc = r.get("subsector_description") or ""
        subsector = {
            "subsector_id": r["subsector_id"],
            "layer_id": r["layer_id"],
            "code": r["subsector_code"],
            "name_zh": r["subsector_name_zh"],
            "name_en": r["subsector_name_en"],
            "hhi_index": hhi_val,
            "hhi_tier": _classify_hhi(hhi_val),
            "avg_margin_pct": float(r["subsector_avg_margin_pct"] or 0.0),
            "description": desc,
            "chokepoints": _split_chokepoints(desc),
        }

    financial_profile: Optional[Dict[str, Any]] = None
    if r.get("company_id") is not None:
        seg_gm = r.get("segment_gross_margin_pct")
        seg_om = r.get("segment_operating_margin_pct")
        eff_gm = seg_gm if seg_gm is not None else r["gross_margin_pct"]
        eff_om = seg_om if seg_om is not None else r["operating_margin_pct"]

        financial_profile = {
            "company_id": r["company_id"],
            "ticker": r["ticker"],
            "exchange": r["exchange"],
            "headquarters_country": r["headquarters_country"],
            "market_cap_usd_bil": r["market_cap_usd_bil"],
            "annual_revenue_usd_bil": r["annual_revenue_usd_bil"],
            "gross_margin_pct": r["gross_margin_pct"],
            "operating_margin_pct": r["operating_margin_pct"],
            "segment_gross_margin_pct": seg_gm,
            "segment_operating_margin_pct": seg_om,
            "effective_gross_margin_pct": eff_gm,
            "effective_operating_margin_pct": eff_om,
            "through_the_cycle_gm_pct": r.get("through_the_cycle_gm_pct"),
            "through_the_cycle_om_pct": r.get("through_the_cycle_om_pct"),
            "rd_intensity_pct": r["rd_intensity_pct"],
            "inventory_days": r["inventory_days"],
            "capex_intensity_pct": r["capex_intensity_pct"],
            "da_intensity_pct": r.get("da_intensity_pct"),
            "moat_tier": r["moat_tier"] or "NARROW_MOAT",
            "moat_type": r["moat_type"] or "",
            "geopolitical_status": r["geopolitical_status"] or "CLEAN",
            "geopolitical_note": r["geopolitical_note"],
            "capex_cyclicality": r["capex_cyclicality"] or "MEDIUM",
            "high_concentration_customer": hcc,
            "entity_scope": r["entity_scope"] or "CONSOLIDATED",
            "segment_revenue_ratio": r["segment_revenue_ratio"] if r["segment_revenue_ratio"] is not None else 1.0,
            "is_idm": bool(r["is_idm"]),
            "data_source": r["data_source"] or "annual_report_curated",
            "ttm_basis": r.get("ttm_basis") or "annual_report_curated",
            "fiscal_period": r["fiscal_period"],
            "fetched_at": r["fetched_at"],
            "source_note": r["source_note"],
        }
        if financial_history is not None:
            financial_profile["history"] = financial_history

    return {
        "node_id": r["node_id"],
        "node_type": r["node_type"],
        "name_zh": r["name_zh"],
        "name_en": r["name_en"],
        "layer_id": r["layer_id"],
        "subsector_id": r["subsector_id"],
        "subsector": subsector,
        "company_id": r["company_id"],
        "elasticity_score": r["elasticity_score"],
        "global_market_share_pct": r["global_market_share_pct"],
        "metadata": meta,
        "financial_profile": financial_profile,
    }


@app.get("/api/v1/health")
def health_check():
    return {"status": "healthy", "service": "Tech Supply Chain Atlas API", "version": "2.0.0"}


@app.get("/api/v1/layers")
def get_layers():
    """取得 8 大正交層級及其巢狀 MECE 次產業 (含 HHI 集中度、動態同業平均營益率、卡脖子瓶頸與節點數)"""
    conn = get_db()
    try:
        cursor = conn.cursor()
        cursor.execute("SELECT * FROM layers ORDER BY layer_id ASC")
        layers = [dict(row) for row in cursor.fetchall()]

        cursor.execute(
            f"""
            SELECT
                s.subsector_id, s.layer_id, s.code, s.name_zh, s.name_en,
                s.hhi_index,
                {LIVE_SUBSECTOR_MARGIN_SQL} AS avg_margin_pct,
                s.description,
                COUNT(n.node_id) AS node_count
            FROM subsectors s
            LEFT JOIN nodes n ON n.subsector_id = s.subsector_id
            GROUP BY s.subsector_id
            ORDER BY s.layer_id ASC, s.hhi_index DESC, s.subsector_id ASC
            """
        )
        subs_by_layer: Dict[int, list] = {}
        for row in cursor.fetchall():
            sd = dict(row)
            hhi_val = float(sd["hhi_index"] or 0.0)
            sd["hhi_index"] = hhi_val
            sd["hhi_tier"] = _classify_hhi(hhi_val)
            sd["avg_margin_pct"] = float(sd["avg_margin_pct"] or 0.0)
            sd["chokepoints"] = _split_chokepoints(sd.get("description"))
            subs_by_layer.setdefault(sd["layer_id"], []).append(sd)

        for layer in layers:
            layer_subs = subs_by_layer.get(layer["layer_id"], [])
            layer["subsectors"] = layer_subs
            layer["node_count"] = sum(int(s["node_count"]) for s in layer_subs)
    finally:
        conn.close()
    return {"data": layers}


@app.get("/api/v1/subsectors")
def get_subsectors(layer_id: Optional[int] = Query(None, ge=1, le=8, description="篩選特定層級 (1~8)")):
    """取得全供應鏈 MECE 次產業 HHI 市場集中度、動態同業平均利潤率與核心卡脖子瓶頸清單"""
    conn = get_db()
    try:
        cursor = conn.cursor()
        base_sql = f"""
            SELECT
                s.subsector_id, s.layer_id, l.code AS layer_code, l.name_zh AS layer_name_zh,
                s.code, s.name_zh, s.name_en, s.hhi_index,
                {LIVE_SUBSECTOR_MARGIN_SQL} AS avg_margin_pct,
                s.description,
                COUNT(n.node_id) AS node_count
            FROM subsectors s
            JOIN layers l ON l.layer_id = s.layer_id
            LEFT JOIN nodes n ON n.subsector_id = s.subsector_id
        """
        if layer_id is not None:
            cursor.execute(
                base_sql + " WHERE s.layer_id = ? GROUP BY s.subsector_id ORDER BY s.hhi_index DESC, s.subsector_id ASC",
                (layer_id,),
            )
        else:
            cursor.execute(
                base_sql + " GROUP BY s.subsector_id ORDER BY s.layer_id ASC, s.hhi_index DESC, s.subsector_id ASC"
            )
        subsectors = []
        for row in cursor.fetchall():
            sd = dict(row)
            hhi_val = float(sd["hhi_index"] or 0.0)
            sd["hhi_index"] = hhi_val
            sd["hhi_tier"] = _classify_hhi(hhi_val)
            sd["avg_margin_pct"] = float(sd["avg_margin_pct"] or 0.0)
            sd["chokepoints"] = _split_chokepoints(sd.get("description"))
            subsectors.append(sd)
    finally:
        conn.close()

    monopoly_cnt = sum(1 for s in subsectors if s["hhi_index"] >= 5000.0)
    high_conc_cnt = sum(1 for s in subsectors if s["hhi_index"] >= 2500.0)
    return {
        "data": subsectors,
        "summary": {
            "total_subsectors": len(subsectors),
            "monopoly_risk_count": monopoly_cnt,
            "highly_concentrated_count": high_conc_cnt,
        },
    }


@app.get("/api/v1/graph")
def get_full_graph():
    """取得圖譜全貌 (全節點含次產業 HHI、動態同業平均營益率與單一真相財務畫像 + 通道分類之正規化依賴邊)"""
    conn = get_db()
    try:
        cursor = conn.cursor()

        cursor.execute(
            f"""
            SELECT
                n.node_id, n.node_type, n.name_zh, n.name_en, n.layer_id,
                n.subsector_id, n.company_id, n.elasticity_score, n.global_market_share_pct, n.metadata,
                s.code AS subsector_code, s.name_zh AS subsector_name_zh, s.name_en AS subsector_name_en,
                s.hhi_index AS subsector_hhi_index,
                {LIVE_SUBSECTOR_MARGIN_SQL} AS subsector_avg_margin_pct,
                s.description AS subsector_description,
                c.ticker, c.exchange, c.headquarters_country,
                c.market_cap_usd_bil, c.annual_revenue_usd_bil,
                c.gross_margin_pct, c.operating_margin_pct, c.rd_intensity_pct,
                c.inventory_days, c.capex_intensity_pct, c.da_intensity_pct,
                c.segment_gross_margin_pct, c.segment_operating_margin_pct,
                c.through_the_cycle_gm_pct, c.through_the_cycle_om_pct, c.ttm_basis,
                c.moat_tier, c.moat_type, c.geopolitical_status, c.geopolitical_note,
                c.capex_cyclicality, c.high_concentration_customer_json,
                c.entity_scope, c.segment_revenue_ratio, c.is_idm,
                c.data_source, c.fiscal_period, c.fetched_at, c.source_note
            FROM nodes n
            LEFT JOIN subsectors s ON n.subsector_id = s.subsector_id
            LEFT JOIN companies c ON n.company_id = c.company_id
            ORDER BY n.layer_id ASC, n.node_id ASC
            """
        )
        raw_nodes = cursor.fetchall()
        nodes = [_build_node_payload(row) for row in raw_nodes]

        cursor.execute("SELECT * FROM edges ORDER BY edge_id ASC")
        edges = [dict(row) for row in cursor.fetchall()]

        cursor.execute("SELECT count(*) FROM subsectors")
        total_subsectors = cursor.fetchone()[0]
    finally:
        conn.close()

    live_cnt = sum(
        1 for n in nodes if (n.get("financial_profile") or {}).get("data_source") == "yfinance_live"
    )
    curated_cnt = sum(
        1 for n in nodes if (n.get("financial_profile") or {}).get("data_source") == "annual_report_curated"
    )

    return {
        "nodes": nodes,
        "edges": edges,
        "summary": {
            "total_nodes": len(nodes),
            "total_edges": len(edges),
            "total_subsectors": total_subsectors,
            "financials_coverage_count": live_cnt + curated_cnt,
            "live_financials_count": live_cnt,
            "curated_financials_count": curated_cnt,
        },
    }


@app.get("/api/v1/nodes/{node_id}")
def get_node_detail(node_id: str):
    """取得單一節點完整財務畫像 (含 3Y-4Y 歷史面板)、次產業 HHI 與上下游關聯"""
    conn = get_db()
    try:
        cursor = conn.cursor()
        cursor.execute(
            f"""
            SELECT
                n.node_id, n.node_type, n.name_zh, n.name_en, n.layer_id,
                n.subsector_id, n.company_id, n.elasticity_score, n.global_market_share_pct, n.metadata,
                s.code AS subsector_code, s.name_zh AS subsector_name_zh, s.name_en AS subsector_name_en,
                s.hhi_index AS subsector_hhi_index,
                {LIVE_SUBSECTOR_MARGIN_SQL} AS subsector_avg_margin_pct,
                s.description AS subsector_description,
                c.ticker, c.exchange, c.headquarters_country,
                c.market_cap_usd_bil, c.annual_revenue_usd_bil,
                c.gross_margin_pct, c.operating_margin_pct, c.rd_intensity_pct,
                c.inventory_days, c.capex_intensity_pct, c.da_intensity_pct,
                c.segment_gross_margin_pct, c.segment_operating_margin_pct,
                c.through_the_cycle_gm_pct, c.through_the_cycle_om_pct, c.ttm_basis,
                c.moat_tier, c.moat_type, c.geopolitical_status, c.geopolitical_note,
                c.capex_cyclicality, c.high_concentration_customer_json,
                c.entity_scope, c.segment_revenue_ratio, c.is_idm,
                c.data_source, c.fiscal_period, c.fetched_at, c.source_note
            FROM nodes n
            LEFT JOIN subsectors s ON n.subsector_id = s.subsector_id
            LEFT JOIN companies c ON n.company_id = c.company_id
            WHERE n.node_id = ?
            """,
            (node_id,),
        )
        row = cursor.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail=f"節點不存在: {node_id}")

        history: List[Dict[str, Any]] = []
        if row["company_id"] is not None:
            cursor.execute(
                """
                SELECT fiscal_year, fiscal_period_end, annual_revenue_usd_bil,
                       gross_margin_pct, operating_margin_pct, rd_intensity_pct,
                       capex_intensity_pct, da_intensity_pct, inventory_days, data_source
                FROM company_financial_history
                WHERE company_id = ?
                ORDER BY fiscal_year DESC
                """,
                (row["company_id"],),
            )
            history = [dict(h) for h in cursor.fetchall()]
    finally:
        conn.close()
    return {"data": _build_node_payload(row, financial_history=history)}


class ShockRequest(BaseModel):
    node_id: str = Field(..., description="外生衝擊源節點 ID, 如 'COMP_TSMC'")
    shock_pct: float = Field(30.0, ge=1.0, le=100.0, description="產能受損百分比 (1.0 ~ 100.0)")
    max_depth: int = Field(5, ge=1, le=10, description="最大傳導階數")
    duration_days: int = Field(90, ge=1, le=365, description="斷鏈持續天數 T_shock (預設 90 天)")
    margin_basis: Literal["ttm", "through_the_cycle"] = Field(
        "ttm",
        description="利潤率口徑：'ttm' (4Q GAAP TTM + 部門覆寫) 或 'through_the_cycle' (3Y-4Y 跨景氣週期平均)",
    )


@app.post("/api/v1/simulate/shock")
def run_shock_simulation(req: ShockRequest):
    """
    執行單點斷鏈衝擊模擬 (Comonotonic Bottleneck + Channel-Aware DIO + Own/Spillover VAaR)
    """
    try:
        result = simulate_supply_shock(
            trigger_node_id=req.node_id,
            shock_magnitude_pct=req.shock_pct,
            max_depth=req.max_depth,
            duration_days=req.duration_days,
            margin_basis=req.margin_basis,
        )
        return {"status": "success", "data": result}
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"衝擊模擬運算失敗: {str(e)}")


@app.get("/api/v1/simulate/systemic-risk")
def get_systemic_risk_rankings(
    shock_pct: float = Query(50.0, ge=1.0, le=100.0, description="基準斷鏈衝擊幅度 (%)"),
    duration_days: int = Query(90, ge=1, le=365, description="斷鏈持續天數 T_shock"),
    max_depth: int = Query(5, ge=1, le=10, description="最大傳導階數"),
    margin_basis: Literal["ttm", "through_the_cycle"] = Query(
        "ttm", description="利潤率口徑 ('ttm' | 'through_the_cycle')"
    ),
):
    """
    取得全供應鏈節點之系統性風險脆弱度排行 (預設依外溢附加價值損失 Spillover VAaR 排序)
    """
    try:
        rankings = calculate_systemic_risk_index(
            shock_magnitude_pct=shock_pct,
            duration_days=duration_days,
            max_depth=max_depth,
            margin_basis=margin_basis,
        )
        return {"status": "success", "data": rankings}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"系統性風險評估失敗: {str(e)}")


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("main:app", host="127.0.0.1", port=8000, reload=True)
