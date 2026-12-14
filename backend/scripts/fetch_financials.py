"""
自動化財報擷取與單一真相快照產生腳本 (Automated Financials ETL via yfinance - 4Q GAAP TTM + 3Y-4Y Panel)
=============================================================================================================
遵循真實性與可檢驗性 (Reproducibility) 原則：
1. 由 data/seed/sample_nodes.json 讀取全部半導體與科技硬體企業節點 (101 家，含 Ajinomoto 與 Hoya)。
2. 優先以 yfinance 季報 (quarterly_financials / quarterly_balance_sheet / quarterly_cashflow) 計算嚴格對齊之
   4Q GAAP TTM 營收、毛利率、營業利益率、R&D 強度、CapEx 強度、D&A 強度與平均存貨 DIO (avg_inv / TTM_COGS * 365)，
   徹底消除 FY2025 與 TTM 跨期錯配及 tk.info 統計口徑分歧；同步擷取 3Y-4Y 年度財報面板以計算跨景氣週期利潤率。
3. 針對非公開/已下市主體 (Carl Zeiss SMT, JSR, Shinko, Alphawave, TRUMPF, Huawei / HiSilicon, YMTC) 或 yfinance 財報欄位缺漏項目，
   以年報/招股書策展數據補齊並明確標註 data_source 與 source_note，絕不捏造隨機數值或殘留靜默空值。
4. 嚴格執行範疇隔離 (Scope Isolation) 與部門利潤率隔離 (Segment Margin Isolation)：
   - COMP_APPLE_SILICON、COMP_HUAWEI_HISILICON 與 COMP_ALPHAWAVE (2025/06 由高通收購) 標記為 INTERNAL_DIVISION (segment_revenue_ratio = 0.0)。
   - L8 與多角化集團 (Microsoft Intelligent Cloud, Apple Products, Broadcom Semiconductor Solutions, Meta AI Compute,
     Amazon AWS, Google Cloud, Samsung Foundry/Memory, Ajinomoto Functional Materials, Hoya IT, Siemens EDA, TRUMPF,
     Shin-Etsu, Nikon, Amphenol, Linde, Air Liquide) 均標註 BUSINESS_UNIT、年報佐證之 segment_revenue_ratio 與部門利潤率覆寫。
5. 輸出可重現、含時間戳與歷史面板之靜態快照 data/seed/financials_snapshot.json，供 init_db.py 離線確定性匯入。
"""

from __future__ import annotations

import argparse
import json
import math
import os
import shutil
import sys
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import certifi


def _ensure_ascii_ca_bundle() -> None:
    """
    修復 Windows 系統上虛擬環境路徑含非 ASCII (中文字元) 導致 libcurl / curl_cffi 無法開啟
    certifi CA 憑證檔而拋出 SSLError 的問題。
    """
    ca_src = certifi.where()
    if ca_src and not ca_src.isascii():
        ca_dst = os.path.join(tempfile.gettempdir(), "tech_supply_chain_atlas_cacert.pem")
        if not ca_dst.isascii():
            ca_dst = r"C:\Windows\Temp\tech_supply_chain_atlas_cacert.pem"
        shutil.copyfile(ca_src, ca_dst)
        os.environ["CURL_CA_BUNDLE"] = ca_dst
        os.environ["SSL_CERT_FILE"] = ca_dst
        os.environ["REQUESTS_CA_BUNDLE"] = ca_dst


_ensure_ascii_ca_bundle()

import yfinance as yf  # noqa: E402

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
NODES_SEED_PATH = REPO_ROOT / "data" / "seed" / "sample_nodes.json"
SNAPSHOT_OUT_PATH = REPO_ROOT / "data" / "seed" / "financials_snapshot.json"

# 預設匯率備援 (僅當即時匯率抓取失敗時使用)
FALLBACK_FX_PER_USD: Dict[str, float] = {
    "USD": 1.0,
    "TWD": 32.5,
    "JPY": 155.0,
    "KRW": 1360.0,
    "EUR": 0.92,
    "HKD": 7.82,
    "CNY": 7.15,
    "GBP": 0.78,
}

# 財務報表申報幣別與 Yahoo info.financialCurrency 出現落差之已知雙重掛牌企業 (如中芯國際 HKEX 財報以 USD 申報)
STATEMENT_CURRENCY_OVERRIDES: Dict[str, str] = {
    "0981.HK": "USD",
}

# 純 IP / 軟體 / 數位平台零實體存貨企業清單 (DIO = 0.0 為真實會計結構，非缺漏)
ZERO_INVENTORY_NODES = {
    "COMP_ARM",
    "COMP_SYNOPSYS",
    "COMP_CADENCE",
    "COMP_EMEMORY",
    "COMP_META",
}

# ==============================================================================
# 1. 全 101 家企業結構性口徑、護城河、地緣政治、客戶集中度與部門佔比策展設定
# ==============================================================================
COMPANY_STRUCTURAL_PROFILES: Dict[str, Dict[str, Any]] = {
    # --- L1 材料 ---
    "COMP_SHIN_ETSU": {
        "entity_scope": "BUSINESS_UNIT",
        "segment_revenue_ratio": 0.36,
        "segment_gross_margin_pct": 44.0,
        "segment_operating_margin_pct": 34.8,
        "scope_note": "信越化學電子材料部門 (矽晶圓/光阻/光罩基板) 佔合併營收約 36%，FY2025 部門營益率 34.8% (¥324.7B / ¥934.3B)",
        "moat_tier": "WIDE_MOAT",
        "moat_type": "12 吋超低缺陷單晶矽長晶技術與極高良率製程專利壁壘",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "HIGH",
        "high_concentration_customer": {
            "customerName": "台積電 (TSMC)",
            "exposurePct": 20.0,
            "riskNote": "先進 12 吋矽晶圓與高階光阻主力供應台積電，佔半導體電子材料部門營收約 20%",
        },
    },
    "COMP_SUMCO": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "全球第二大 300mm 先進邏輯與記憶體矽晶圓廠，長約鎖定先進晶圓廠",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "HIGH",
    },
    "COMP_GLOBALWAFERS": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "NARROW_MOAT",
        "moat_type": "跨歐美亞日多元生產基地與 CHIPS Act 美國 12 吋矽晶圓廠佈局",
        "geopolitical_status": "CHIPS_ACT_BENEFICIARY",
        "geopolitical_note": "獲美國晶片法案 4.06 億美元補助於德州興建 12 吋先進矽晶圓廠",
        "capex_cyclicality": "HIGH",
    },
    "COMP_JSR": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "EUV/ArFi 光阻劑與金屬氧化物光阻 (Inpria) 化學配方獨占 (2024 年 6 月由日本官民基金 JIC 私有化)",
        "geopolitical_status": "EXPORT_CONTROLLED",
        "geopolitical_note": "日本經濟產業省對先進半導體光阻維持嚴格出口審查，且已由國家隊 JIC 收購下市",
        "capex_cyclicality": "MEDIUM",
        "high_concentration_customer": {
            "customerName": "台積電 (TSMC)",
            "exposurePct": 28.0,
            "riskNote": "先進 EUV/ArFi 光阻高度集中於台積電等少數先進邏輯晶圓廠",
        },
    },
    "COMP_TOK": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "全球第一大光阻劑與先進封裝 (CoWoS/HBM) 厚膜光阻配方壟斷",
        "geopolitical_status": "EXPORT_CONTROLLED",
        "geopolitical_note": "高階 EUV / ArF 光阻劑屬日本先進半導體材料出口審查範疇",
        "capex_cyclicality": "MEDIUM",
        "high_concentration_customer": {
            "customerName": "台積電 (TSMC)",
            "exposurePct": 24.0,
            "riskNote": "先進光阻與 CoWoS 厚膜光阻主力客戶為台積電，佔營收約 24%",
        },
    },
    "COMP_STELLA_CHEMIFA": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "12N (99.9999999999%) 超高純度半導體蝕刻級氟化氫全球壟斷",
        "geopolitical_status": "EXPORT_CONTROLLED",
        "geopolitical_note": "高純度氟化氫屬關鍵戰略化學品，曾列入日韓貿易出口管制核心品項",
        "capex_cyclicality": "MEDIUM",
        "high_concentration_customer": {
            "customerName": "台積電 (TSMC)",
            "exposurePct": 32.0,
            "riskNote": "高純度氟化氫主力供應台積電與韓系先進晶圓廠，單一最大客戶佔比約 32%",
        },
    },
    "COMP_DUPONT": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "scope_note": (
            "2025年11月1日自杜邦 (DuPont, DD) 完成免稅分拆獨立上市 (NYSE: Q)，更名為 Qnity Electronics (啟諾迪)，"
            "為 100% 純半導體技術與先進電子互連材料公司，故以合併口徑 CONSOLIDATED (segment_revenue_ratio=1.0) 計入，"
            "徹底修正原 DD 剩餘工業集團之範疇錯配。"
        ),
        "moat_tier": "WIDE_MOAT",
        "moat_type": "承襲原杜邦電子與羅門哈斯逾 50 年技術積累，主導 IC1000 CMP 化學機械研磨墊、EUV/ArF 光阻與先進封裝互連材料認證壁壘",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "MEDIUM",
    },
    "COMP_LINDE": {
        "entity_scope": "BUSINESS_UNIT",
        "segment_revenue_ratio": 0.09,
        "scope_note": "Linde Electronics 終端應用 (晶圓廠現場製氣與特氣) 佔集團總營收約 9% (FY2024 10-K)",
        "moat_tier": "WIDE_MOAT",
        "moat_type": "晶圓廠 15-20 年照付不議 (Take-or-Pay) 現場製氣管線網路與超高純度特氣純化專利",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "LOW",
    },
    "COMP_AIR_LIQUIDE": {
        "entity_scope": "BUSINESS_UNIT",
        "segment_revenue_ratio": 0.10,
        "scope_note": "Air Liquide Electronics 業務線佔集團 Gas & Services 營收約 10% (FY2024/25 URD)",
        "moat_tier": "WIDE_MOAT",
        "moat_type": "先進前驅物 (ALOHA/Voltaix) 與歐亞晶圓廠現場超純氣體基礎設施長約鎖定",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "LOW",
    },
    "COMP_AJINOMOTO": {
        "entity_scope": "BUSINESS_UNIT",
        "segment_revenue_ratio": 0.06,
        "segment_gross_margin_pct": 66.0,
        "segment_operating_margin_pct": 53.9,
        "scope_note": (
            "味之素電子機能材料事業 (子公司 Ajinomoto Fine-Techno，核心產品 ABF 載板絕緣增層膜) "
            "FY2025 單獨營收 ¥98.38B (佔集團約 6.0%)、營業利益 ¥53.01B (部門營益率 53.9%，遠高於食品本業合併營益率 ~10.8%)"
        ),
        "moat_tier": "WIDE_MOAT",
        "moat_type": "全球約 95% 高階 CPU/GPU/AI ASIC 載板用 ABF 絕緣增層膜配方與超低熱膨脹係數專利獨家壟斷",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "MEDIUM",
        "high_concentration_customer": {
            "customerName": "揖斐電 (Ibiden)",
            "exposurePct": 32.0,
            "riskNote": "ABF 膜高度集中於全球前四大載板廠 (Ibiden 32%、欣興 25%、Shinko 20%、南電 14%)",
        },
    },
    "COMP_HOYA": {
        "entity_scope": "BUSINESS_UNIT",
        "segment_revenue_ratio": 0.38,
        "segment_gross_margin_pct": 68.0,
        "segment_operating_margin_pct": 54.2,
        "scope_note": (
            "豪雅資訊科技 (Information Technology) 部門涵蓋 EUV 空白光罩基板、FPD 光罩與 HDD 玻璃基板，"
            "FY2026 年報揭露部門營收 ¥354.75B (佔集團約 38%)、部門稅前/營業利益 ¥192.3B (部門利潤率 54.2%，遠高於醫療光學事業)"
        ),
        "moat_tier": "WIDE_MOAT",
        "moat_type": "全球約 75% EUV 反射式空白光罩基板 (40 對 Mo/Si 多層膜零缺陷沉積) 寡占壁壘",
        "geopolitical_status": "EXPORT_CONTROLLED",
        "geopolitical_note": "EUV 空白光罩基板列屬日本先進半導體材料出口審查關鍵品項",
        "capex_cyclicality": "MEDIUM",
        "high_concentration_customer": {
            "customerName": "台積電 (TSMC)",
            "exposurePct": 28.0,
            "riskNote": "EUV 空白光罩高度集中於台積電、三星與 Intel 三大先進邏輯晶圓廠，台積電佔 IT 部門營收約 28%",
        },
    },

    # --- L2 設備 ---
    "COMP_ASML": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "EUV / High-NA EUV 微影技術全球 100% 獨占、數十年光學與光源供應鏈鎖定",
        "geopolitical_status": "EXPORT_CONTROLLED",
        "geopolitical_note": "受荷蘭政府出口執照及美國 FDPR 管制，全面禁止對中國出口 EUV 與最先進浸潤式 DUV 機台",
        "capex_cyclicality": "HIGH",
        "high_concentration_customer": {
            "customerName": "台積電 (TSMC)",
            "exposurePct": 36.0,
            "riskNote": "前兩大先進邏輯與記憶體客戶貢獻逾半 EUV 訂單，具資本支出週期波動性",
        },
    },
    "COMP_CARL_ZEISS": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "scope_note": "單獨對應 Carl Zeiss SMT GmbH (蔡司半導體製造技術事業體，ASML 持股 24.9%，非上市母體為卡爾蔡司基金會)",
        "moat_tier": "WIDE_MOAT",
        "moat_type": "極紫外光多層膜布拉格反射鏡原子級拋光絕對壟斷 (ASML 唯一光學夥伴)",
        "geopolitical_status": "EXPORT_CONTROLLED",
        "geopolitical_note": "隨 ASML EUV 系統受歐美聯合出口管制約束",
        "capex_cyclicality": "HIGH",
        "high_concentration_customer": {
            "customerName": "艾司摩爾 (ASML)",
            "exposurePct": 90.0,
            "riskNote": "與 ASML 深度交叉持股與共同研發，營收高度綁定 ASML 機台出貨節奏",
        },
    },
    "COMP_APPLIED_MATERIALS": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "全球最廣泛的半導體薄膜沉積 (PVD/CVD/ALD)、離子植入與 CMP 設備專利與裝機基數",
        "geopolitical_status": "EXPORT_CONTROLLED",
        "geopolitical_note": "受美國商務部 BIS 出口管制規則限制先進邏輯/DRAM/NAND 設備對中銷售",
        "capex_cyclicality": "HIGH",
    },
    "COMP_LAM_RESEARCH": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "高深寬比電漿蝕刻 (HAR Etch) 與 3D NAND/HBM TSV 沉積設備絕對主導與高毛利售後服務",
        "geopolitical_status": "EXPORT_CONTROLLED",
        "geopolitical_note": "受美國 BIS 管制限制 128 層以上 NAND 與先進邏輯/DRAM 蝕刻機對中出口",
        "capex_cyclicality": "HIGH",
    },
    "COMP_TOKYO_ELECTRON": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "EUV 專用塗布顯影機 (Coater/Developer) 全球近 100% 獨占與超高深寬比蝕刻技術",
        "geopolitical_status": "EXPORT_CONTROLLED",
        "geopolitical_note": "受日本經濟產業省 23 項先進半導體設備出口管制清單規範",
        "capex_cyclicality": "HIGH",
        "high_concentration_customer": {
            "customerName": "台積電 (TSMC)",
            "exposurePct": 24.0,
            "riskNote": "EUV Track 塗布顯影設備主力客戶為台積電，佔營收約 24%",
        },
    },
    "COMP_KLA": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "光學圖案化晶圓缺陷檢測與製程良率控制系統全球 >55% 壟斷，高毛利軟體演算法護城河",
        "geopolitical_status": "EXPORT_CONTROLLED",
        "geopolitical_note": "受美國 BIS 先進製程量測設備出口限制",
        "capex_cyclicality": "HIGH",
    },
    "COMP_LASERTEC": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "EUV 光化空白/圖案光罩缺陷檢測機 (ACTIS) 全球 100% 獨家壟斷",
        "geopolitical_status": "EXPORT_CONTROLLED",
        "geopolitical_note": "屬日本先進 EUV 光罩檢測出口管制核心設備",
        "capex_cyclicality": "HIGH",
        "high_concentration_customer": {
            "customerName": "台積電 (TSMC)",
            "exposurePct": 42.0,
            "riskNote": "EUV 檢測設備高度集中於台積電、Intel 與三星三大先進邏輯廠",
        },
    },
    "COMP_SCREEN": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "單晶圓濕法清洗機 (Single-Wafer Wet Cleaning) 全球第一大 (>45% 市佔)",
        "geopolitical_status": "EXPORT_CONTROLLED",
        "geopolitical_note": "先進製程晶圓清洗機台受日本半導體設備出口管制審查",
        "capex_cyclicality": "HIGH",
    },
    "COMP_NIKON": {
        "entity_scope": "BUSINESS_UNIT",
        "segment_revenue_ratio": 0.30,
        "segment_gross_margin_pct": 42.0,
        "segment_operating_margin_pct": 14.0,
        "scope_note": "Nikon Precision Equipment (半導體與面板微影機) 佔集團總營收約 30%，FY2025 部門營益率 14.0% (¥41.3B / ¥295.4B)",
        "moat_tier": "NARROW_MOAT",
        "moat_type": "ArF 浸潤式與 KrF DUV 曝光機光學專利積累，為 ASML 外全球少數 DUV 供應商",
        "geopolitical_status": "EXPORT_CONTROLLED",
        "geopolitical_note": "浸潤式 ArF DUV 微影設備列入日本先進設備出口管制清單",
        "capex_cyclicality": "HIGH",
        "high_concentration_customer": {
            "customerName": "英特爾 (Intel)",
            "exposurePct": 35.0,
            "riskNote": "歷史上高度依賴 Intel 曝光機採購週期",
        },
    },

    # --- L3 EDA / IP ---
    "COMP_SYNOPSYS": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "先進製程數位合成與簽核工具寡占、併購 Ansys 強化多物理系統模擬、高轉換成本訂閱制",
        "geopolitical_status": "EXPORT_CONTROLLED",
        "geopolitical_note": "GAAFET / 3nm 以下先進 EDA 軟體受美國商務部 BIS 出口管制",
        "capex_cyclicality": "LOW",
    },
    "COMP_CADENCE": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "類比/混合訊號設計 (Virtuoso) 與 Palladium 硬體仿真系統高黏著度寡占護城河",
        "geopolitical_status": "EXPORT_CONTROLLED",
        "geopolitical_note": "先進節點 GAAFET EDA 軟體受美國出口管制規範",
        "capex_cyclicality": "LOW",
    },
    "COMP_SIEMENS_EDA": {
        "entity_scope": "BUSINESS_UNIT",
        "segment_revenue_ratio": 0.04,
        "segment_gross_margin_pct": 75.0,
        "segment_operating_margin_pct": 14.9,
        "scope_note": "Siemens EDA (原 Mentor Graphics) 隸屬西門子 Digital Industries Software，估算佔 Siemens AG 合併營收約 4%；採用 FY2025 Digital Industries 部門利潤率 14.9%",
        "moat_tier": "WIDE_MOAT",
        "moat_type": "Calibre 物理驗證 (DRC/LVS) 黃金簽核標準與 Tessent 可測性設計 (DFT) 產業壟斷",
        "geopolitical_status": "EXPORT_CONTROLLED",
        "geopolitical_note": "先進製程實體簽核 EDA 工具受歐美出口管制約束",
        "capex_cyclicality": "LOW",
    },
    "COMP_ARM": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "全球 >99% 行動運算與崛起中資料中心 CPU 指令集生態壟斷、授權金與權利金複利飛輪",
        "geopolitical_status": "EXPORT_CONTROLLED",
        "geopolitical_note": "Armv9 Neoverse 高階運算核心授權受美英對中科技出口規範限制",
        "capex_cyclicality": "LOW",
        "high_concentration_customer": {
            "customerName": "聯發科技 (MediaTek)",
            "exposurePct": 20.0,
            "riskNote": "行動處理器與邊緣運算核心權利金高度集中於前五大 SoC 客戶，聯發科佔比約 20%",
        },
    },
    "COMP_EMEMORY": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "嵌入式非揮發性記憶體 (OTP/PUF) 矽智財近 100% 毛利與全球晶圓代工廠認證壁壘",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "LOW",
        "high_concentration_customer": {
            "customerName": "台積電 (TSMC)",
            "exposurePct": 25.0,
            "riskNote": "晶圓代工平台授權與權利金高度集中於台積電生態系 (約 25%)",
        },
    },
    "COMP_ALPHAWAVE": {
        "entity_scope": "INTERNAL_DIVISION",
        "segment_revenue_ratio": 0.0,
        "scope_note": (
            "2025 年 6 月由高通 (Qualcomm) 以 ~$2.4B 收購並自倫敦證交所下市納入內部高速互連 IP 部門；"
            "標記為 INTERNAL_DIVISION (segment_revenue_ratio=0.0) 以杜絕與母公司 COMP_QUALCOMM 重複計算"
        ),
        "moat_tier": "NARROW_MOAT",
        "moat_type": "112G/224G PAM4 SerDes 與 UCIe Chiplet 高速互連 IP (2025 年由高通收購納為內部部門)",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "MEDIUM",
        "high_concentration_customer": {
            "customerName": "高通 (Qualcomm 內部主力)",
            "exposurePct": 35.0,
            "riskNote": "收購後整合為高通資料中心與 AI 高速 SerDes/UCIe 內部核心 IP 部門",
        },
    },

    # --- L4 IC 設計 ---
    "COMP_NVIDIA": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "CUDA 軟體開發者護城河、NVLink 機櫃級高速互連與全棧 AI 系統定價權",
        "geopolitical_status": "EXPORT_CONTROLLED",
        "geopolitical_note": "H100/H200/Blackwell 高算力 AI 晶片受美國 BIS 總運算效能 (TPP) 與密度門檻出口管制",
        "capex_cyclicality": "MEDIUM",
    },
    "COMP_AMD": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "x86 交叉授權雙寡占、領先的 Chiplet 封裝架構 (EPYC/Instinct) 與 ROCm 開放 AI 生態",
        "geopolitical_status": "EXPORT_CONTROLLED",
        "geopolitical_note": "Instinct MI300/MI325 高算力 AI 加速器受美國 BIS 出口管制",
        "capex_cyclicality": "MEDIUM",
    },
    "COMP_BROADCOM": {
        "entity_scope": "BUSINESS_UNIT",
        "segment_revenue_ratio": 0.58,
        "segment_gross_margin_pct": 67.5,
        "segment_operating_margin_pct": 57.6,
        "scope_note": (
            "Broadcom FY2025 Form 10-K Note 15：Semiconductor Solutions 部門營收 $36.86B 佔合併總營收 $63.89B 之 57.7% (~58%)，"
            "部門營業利益 $21.23B (部門營益率 57.6%，未扣除集團未分攤攤銷)，隔離 VMware 基礎設施軟體業務"
        ),
        "moat_tier": "WIDE_MOAT",
        "moat_type": "雲端巨頭客製化 AI ASIC (TPU/MTIA) 領導地位、51.2T 乙太網交換晶片與 VMware 高黏著度軟體",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "LOW",
        "high_concentration_customer": {
            "customerName": "天弘科技 / 雲端系統整合 (Celestica)",
            "exposurePct": 22.0,
            "riskNote": "客製化 AI ASIC 與 800G 交換晶片透過系統整合夥伴高度集中於少數北美超大規模雲端商",
        },
    },
    "COMP_QUALCOMM": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "3G/4G/5G 通訊標準必要專利 (SEP) 授權庫與旗艦 Snapdragon 行動/車用平台",
        "geopolitical_status": "EXPORT_CONTROLLED",
        "geopolitical_note": "對華為等特定實體清單客戶之 4G/5G 晶片供貨執照遭美商務部撤銷",
        "capex_cyclicality": "MEDIUM",
        "high_concentration_customer": {
            "customerName": "蘋果公司 (Apple)",
            "exposurePct": 22.0,
            "riskNote": "iPhone 5G 基頻晶片佔營收逾兩成，面臨蘋果自研數據機逐步切換風險",
        },
    },
    "COMP_MEDIATEK": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "NARROW_MOAT",
        "moat_type": "高能耗比天璣 (Dimensity) 旗艦 SoC、Wi-Fi 7 與全球最大智慧型手機晶片出貨規模",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "MEDIUM",
    },
    "COMP_APPLE_SILICON": {
        "entity_scope": "INTERNAL_DIVISION",
        "segment_revenue_ratio": 0.0,
        "scope_note": "蘋果公司 (AAPL) 內部自研晶片設計部門；引用母公司 AAPL 公開財報比率供參考，segment_revenue_ratio=0.0 以杜絕與 COMP_APPLE 附加價值重複計算",
        "moat_tier": "WIDE_MOAT",
        "moat_type": "自研統一記憶體架構與最先進 3nm/2nm 首發獨占，與 macOS/iOS 深度垂直整合",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "LOW",
        "high_concentration_customer": {
            "customerName": "蘋果公司 (Apple 內部專屬)",
            "exposurePct": 100.0,
            "riskNote": "100% 內部供應 Apple 終端硬體，無外部營收",
        },
    },
    "COMP_MARVELL": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "NARROW_MOAT",
        "moat_type": "資料中心 800G/1.6T PAM4 光通訊 DSP 領導地位與 AWS Trainium 客製化 AI ASIC 合作",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "MEDIUM",
        "high_concentration_customer": {
            "customerName": "亞馬遜 (Amazon AWS)",
            "exposurePct": 25.0,
            "riskNote": "客製化 AI ASIC 與光通訊 DSP 成長高度連動 AWS 等少數 CSP 資本支出",
        },
    },
    "COMP_REALTEK": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "NARROW_MOAT",
        "moat_type": "PC/網通乙太網控制晶片、音訊編解碼器與 Wi-Fi 6E/7 高性價比量產規模",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "MEDIUM",
    },
    "COMP_TEXAS_INSTRUMENTS": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "is_idm": True,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "300mm 類比晶圓廠成本優勢 (較 200mm 降本 ~40%)、8 萬種長尾產品與數十年設計導入壽命",
        "geopolitical_status": "CHIPS_ACT_BENEFICIARY",
        "geopolitical_note": "獲美國晶片法案 16 億美元直接補助擴建德州與猶他州 300mm 類比晶圓廠",
        "capex_cyclicality": "HIGH",
    },
    "COMP_ADI": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "is_idm": True,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "高精度訊號轉換器 (ADC/DAC)、電動車 BMS 與工業/航太高黏著度類比晶片",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "MEDIUM",
    },

    # --- L5 晶圓代工與 IDM ---
    "COMP_TSMC": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "先進製程 (5nm/3nm/2nm) >90% 市佔、開放創新平台 (OIP) 與 CoWoS 先進封裝生態絕對主導",
        "high_concentration_customer": {
            "customerName": "蘋果 (Apple)",
            "exposurePct": 22.0,
            "riskNote": "第一大客戶貢獻逾兩成營收，但憑藉先進製程技術獨占具備極強議價轉嫁能力",
        },
        "geopolitical_status": "CHIPS_ACT_BENEFICIARY",
        "geopolitical_note": "獲美國晶片法案 66 億美元直接補助建置亞利桑那廠，身處全球半導體地緣政治核心中樞",
        "capex_cyclicality": "HIGH",
    },
    "COMP_UMC": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "NARROW_MOAT",
        "moat_type": "22nm/28nm 高壓 OLED DDIC 與車用特殊製程穩健良率，與 Intel 合作 12nm FinFET",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "MEDIUM",
    },
    "COMP_GLOBALFOUNDRIES": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "NARROW_MOAT",
        "moat_type": "22FDX FD-SOI、矽光子與歐美本土國防/車用可信賴晶圓代工認證壁壘",
        "geopolitical_status": "CHIPS_ACT_BENEFICIARY",
        "geopolitical_note": "獲美國晶片法案 15 億美元補助擴建紐約與佛蒙特州晶圓廠，服務歐美國防與車用安全供應鏈",
        "capex_cyclicality": "HIGH",
    },
    "COMP_SMIC": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "NARROW_MOAT",
        "moat_type": "中國境內最大晶圓代工廠，受惠內循環政策與龐大本土成熟製程需求",
        "geopolitical_status": "ENTITY_LIST",
        "geopolitical_note": "名列美國商務部實體清單 (Entity List)，嚴格限制取得先進微影機與美國半導體設備技術",
        "capex_cyclicality": "HIGH",
        "high_concentration_customer": {
            "customerName": "華為海思 (Huawei HiSilicon)",
            "exposurePct": 30.0,
            "riskNote": "先進 N+2 製程產能高度集中於中國本土頭號客戶華為海思 (約 30%)",
        },
    },
    "COMP_SAMSUNG_FOUNDRY": {
        "entity_scope": "BUSINESS_UNIT",
        "segment_revenue_ratio": 0.10,
        "segment_gross_margin_pct": 18.0,
        "segment_operating_margin_pct": -4.0,
        "scope_note": (
            "三星晶圓代工 (Foundry + System LSI) 估算佔三星電子 (005930.KS) 合併營收約 10%；"
            "依 FY2025 DS 部門財報與法說揭露，代工事業受先進節點良率與稼動率壓抑處於小幅虧損/損平邊緣 (-4% OM)，"
            "嚴格隔離記憶體景氣週期之高毛利，避免誤套集團 46% 記憶體高營益率"
        ),
        "is_idm": True,
        "moat_tier": "NARROW_MOAT",
        "moat_type": "全球唯三具備 3nm GAA 先進邏輯與 HBM 一條龍製造能力之整合大廠，但面臨良率追趕壓力",
        "geopolitical_status": "CHIPS_ACT_BENEFICIARY",
        "geopolitical_note": "獲美國晶片法案 47.45 億美元補助建設德州泰勒先進邏輯廠",
        "capex_cyclicality": "HIGH",
    },
    "COMP_INTEL": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "is_idm": True,
        "moat_tier": "NARROW_MOAT",
        "moat_type": "x86 企業伺服器與 PC 龐大裝機基數，並率先導入 High-NA EUV 與 18A 背面供電 (PowerVia)",
        "geopolitical_status": "CHIPS_ACT_BENEFICIARY",
        "geopolitical_note": "美國晶片法案最大單一受惠企業 (最高 78.65 億美元直接補助與國防 Secure Enclave 計畫)",
        "capex_cyclicality": "HIGH",
    },
    "COMP_INFINEON": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "is_idm": True,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "全球第一大車用微控制器 (AURIX) 與 IGBT/SiC/GaN 功率半導體 IDM 龍頭",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "HIGH",
    },

    # --- L6 封測與 IC 載板 ---
    "COMP_ASE_GROUP": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "NARROW_MOAT",
        "moat_type": "全球第一大 OSAT 規模經濟、VIPack/FoCoS 先進封裝平台與台積電 CoWoS-oS 外溢承接優勢",
        "high_concentration_customer": {
            "customerName": "蘋果 (Apple)",
            "exposurePct": 28.0,
            "riskNote": "SiP 系統級封裝模組與 EMS 業務高度依賴蘋果消費電子拉貨週期",
        },
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "MEDIUM",
    },
    "COMP_AMKOR": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "NARROW_MOAT",
        "moat_type": "美系最大 OSAT、2.5D 先進封裝產能與美國亞利桑那州緊鄰台積電封測廠佈局",
        "high_concentration_customer": {
            "customerName": "蘋果 (Apple)",
            "exposurePct": 25.0,
            "riskNote": "iPhone 通訊 SiP 封裝訂單為最大營收來源",
        },
        "geopolitical_status": "CHIPS_ACT_BENEFICIARY",
        "geopolitical_note": "獲美國晶片法案 4.07 億美元補助於亞利桑那州建置先進封測廠",
        "capex_cyclicality": "MEDIUM",
    },
    "COMP_KYEC": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "NARROW_MOAT",
        "moat_type": "全球最大專業 IC 成品測試與高功耗 AI GPU 預燒測試 (Burn-in) 核心夥伴",
        "high_concentration_customer": {
            "customerName": "輝達 (NVIDIA)",
            "exposurePct": 30.0,
            "riskNote": "高毛利 AI GPU 測試產能高度集中於 NVIDIA Hopper/Blackwell 世代出貨",
        },
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "HIGH",
    },
    "COMP_IBIDEN": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "超大尺寸高層數 AI GPU / 伺服器 ABF 載板微細線路良率與熱翹曲控制領先全球",
        "high_concentration_customer": {
            "customerName": "輝達 (NVIDIA)",
            "exposurePct": 28.0,
            "riskNote": "第一大客戶 NVIDIA 約佔 28%，前兩大 (NVIDIA 28% + Intel 22%) 合計約 50%",
        },
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "HIGH",
    },
    "COMP_SHINKO": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "全球前二高階 Flip-Chip ABF 載板大廠 (2025 年由 JIC Capital 財團收購私有化下市)",
        "high_concentration_customer": {
            "customerName": "英特爾 (Intel)",
            "exposurePct": 35.0,
            "riskNote": "歷史上高度依賴 Intel 伺服器與 PC 處理器載板訂單",
        },
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "HIGH",
    },
    "COMP_UNIMICRON": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "NARROW_MOAT",
        "moat_type": "全球最大 IC 載板產能規模，切入 NVIDIA Blackwell/GB200 高階 ABF 與 HDI 主板供應鏈",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "HIGH",
    },
    "COMP_NAN_YA_PCB": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "NARROW_MOAT",
        "moat_type": "高階網通交換晶片與伺服器 ABF 載板量產實力與台塑集團垂直材料支援",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "HIGH",
        "high_concentration_customer": {
            "customerName": "超微半導體 (AMD)",
            "exposurePct": 25.0,
            "riskNote": "高階 ABF 載板高度集中於 AMD 與網通交換晶片大客戶 (AMD 約 25%)",
        },
    },

    # --- L7 記憶體、被動元件與次系統 ---
    "COMP_SK_HYNIX": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "is_idm": True,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "HBM3 / HBM3e 先進 MR-MUF 堆疊封裝良率領先與 NVIDIA 首發主供合約",
        "high_concentration_customer": {
            "customerName": "輝達 (NVIDIA)",
            "exposurePct": 40.0,
            "riskNote": "高毛利 HBM 記憶體獲利高度仰賴 NVIDIA AI GPU 單一需求周期 (約 40%)",
        },
        "geopolitical_status": "CHIPS_ACT_BENEFICIARY",
        "geopolitical_note": "獲美國晶片法案 4.58 億美元補助於印第安納州興建先進 HBM 封裝廠；對中出口 HBM2+ 受美國 BIS 限制",
        "capex_cyclicality": "HIGH",
    },
    "COMP_MICRON": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "is_idm": True,
        "moat_tier": "NARROW_MOAT",
        "moat_type": "美系唯一先進 DRAM / HBM3e 記憶體三寡占巨頭，具 1-beta/1-gamma 低功耗製程優勢",
        "geopolitical_status": "CHIPS_ACT_BENEFICIARY",
        "geopolitical_note": "獲美國晶片法案 61.65 億美元補助建置紐約與愛達荷州 DRAM 晶圓廠；曾遭中國網信辦審查部分關鍵基建採購",
        "capex_cyclicality": "HIGH",
    },
    "COMP_MURATA": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "全球第一大高容微型 MLCC 陶瓷粉體配方與千層堆疊製程專利 (>40% 高階市佔)",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "MEDIUM",
    },
    "COMP_YAGEO": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "NARROW_MOAT",
        "moat_type": "併購 KEMET/Pulse 成為全球晶片電阻與鉭質電容龍頭，具備一站式被動元件與車用高階組合",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "MEDIUM",
    },
    "COMP_VERTIV": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "資料中心行級液冷分配單元 (CDU)、大型 UPS 與全球現場維運工程師網路壁壘",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "MEDIUM",
    },
    "COMP_AURAS": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "NARROW_MOAT",
        "moat_type": "AI 伺服器水冷板 (Cold Plate)、分歧管與防漏快接頭設計製造能力",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "MEDIUM",
        "high_concentration_customer": {
            "customerName": "廣達電腦 (Quanta)",
            "exposurePct": 28.0,
            "riskNote": "AI 伺服器水冷板與分歧管高度集中於廣達等主要液冷機櫃 ODM (約 28%)",
        },
    },
    "COMP_CCI": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "NARROW_MOAT",
        "moat_type": "全球 AI 伺服器 3D VC 均熱片、高轉速散熱風扇與水冷模組垂直整合龍頭",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "MEDIUM",
        "high_concentration_customer": {
            "customerName": "鴻海精密 (Foxconn)",
            "exposurePct": 30.0,
            "riskNote": "AI 伺服器散熱模組主力供應鴻海 NVL72 整機櫃產線 (約 30%)",
        },
    },
    "COMP_DELTA_ELEC": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "AI 伺服器鈦金級大功率電源 (>97.5% 轉換效率) 與機櫃 Power Shelf 專利與可靠性護城河",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "LOW",
    },
    "COMP_KING_SLIDE": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "AI 超重型伺服器機櫃專利導軌全球逾七至八成絕對市佔，專利築起極深高毛利護城河",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "MEDIUM",
        "high_concentration_customer": {
            "customerName": "鴻海精密 (Foxconn)",
            "exposurePct": 35.0,
            "riskNote": "AI 機櫃重載滑軌主力供貨鴻海等機櫃代工龍頭 (單一客戶約 35%)",
        },
    },
    "COMP_LARGAN": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "旗艦手機潛望式長焦與高片數塑膠/模造玻璃非球面鏡片專利與超精密模具護城河",
        "high_concentration_customer": {
            "customerName": "蘋果 (Apple)",
            "exposurePct": 40.0,
            "riskNote": "旗艦 iPhone 長焦鏡頭份額與新機拉貨節奏高度左右營運",
        },
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "MEDIUM",
    },

    # --- L8 系統整合、EMS 與終端雲端 ---
    "COMP_FOXCONN": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "NARROW_MOAT",
        "moat_type": "全球無可比擬的垂直整合零組件製造與 NVL72 / iPhone 超大規模排產動員力",
        "high_concentration_customer": {
            "customerName": "蘋果 (Apple)",
            "exposurePct": 50.0,
            "riskNote": "消費電子組裝佔比仍高，正加速透過 AI 伺服器機櫃分散風險",
        },
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "LOW",
    },
    "COMP_QUANTA": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "NARROW_MOAT",
        "moat_type": "雲達 (QCT) 深度綁定 Google/Meta/Microsoft 液冷 AI 伺服器機櫃系統設計與全球組裝",
        "high_concentration_customer": {
            "customerName": "谷歌 (Google Cloud)",
            "exposurePct": 28.0,
            "riskNote": "AI 伺服器營收高度集中於北美前四大雲端服務商資本支出 (Google 約 28%、Meta 22%、Microsoft 20%)",
        },
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "MEDIUM",
    },
    "COMP_WISTRON": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "NARROW_MOAT",
        "moat_type": "NVIDIA GPU 運算基板 (UBB/OAM/Compute Board) 高精度 SMT 獨家/主力製造與良率優勢",
        "high_concentration_customer": {
            "customerName": "鴻海 / 輝達 GPU 基板專案 (Foxconn / NVIDIA)",
            "exposurePct": 22.0,
            "riskNote": "高毛利 GPU 基板出貨透過鴻海/廣達整櫃生態高度綁定 NVIDIA 世代交替 (對鴻海直接供貨約 22%)",
        },
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "MEDIUM",
    },
    "COMP_WIWYNN": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "NARROW_MOAT",
        "moat_type": "純白牌雲端伺服器 (Direct ODM) 直供商業模式與客製化 ASIC 伺服器整合優勢",
        "high_concentration_customer": {
            "customerName": "Meta",
            "exposurePct": 52.0,
            "riskNote": "前兩大客戶 (Meta/Microsoft) 佔營收逾八成，資本支出波動具長鞭放大效應",
        },
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "HIGH",
    },
    "COMP_SUPERMICRO": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "NO_MOAT",
        "moat_type": "模組化 Building Block 快速客製液冷機櫃上市速度，但面臨鴻海/廣達/戴爾激烈毛利競爭",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "HIGH",
    },
    "COMP_PEGATRON": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "NO_MOAT",
        "moat_type": "消費電子、網通與車用電子 EMS 大規模製造能力，毛利率受代工競爭壓縮",
        "high_concentration_customer": {
            "customerName": "蘋果 (Apple)",
            "exposurePct": 60.0,
            "riskNote": "iPhone 與消費電子代工佔比高，受終端換機週期影響顯著",
        },
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "LOW",
    },
    "COMP_MICROSOFT": {
        "entity_scope": "BUSINESS_UNIT",
        "segment_revenue_ratio": 0.42,
        "segment_gross_margin_pct": 66.3,
        "segment_operating_margin_pct": 41.35,
        "scope_note": (
            "Microsoft FY2026 Form 10-K：Intelligent Cloud (Azure 雲端與伺服器硬體曝險部門) 營收 $137.79B "
            "佔合併總營收 $331.84B 之 41.5% (~42%)，部門營業利益 $56.97B (營益率 41.35%)、毛利率 ~66.3% (FY25 10-K)，"
            "嚴格隔離 Office/LinkedIn/Windows 純軟體授權營收"
        ),
        "moat_tier": "WIDE_MOAT",
        "moat_type": "企業級 Windows/M365 生產力生態系、Azure 雲端 AI 平台與高轉換成本企業鎖定",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "LOW",
    },
    "COMP_AMAZON": {
        "entity_scope": "BUSINESS_UNIT",
        "segment_revenue_ratio": 0.18,
        "segment_gross_margin_pct": 64.0,
        "segment_operating_margin_pct": 35.4,
        "scope_note": (
            "Amazon FY2025 Form 10-K：Amazon Web Services (AWS) 營收 $128.7B (佔集團總營收約 18%)、"
            "部門營業利益 $45.6B (部門營益率 35.4%，遠高於電商零售合併營益率 ~11%)"
        ),
        "moat_tier": "WIDE_MOAT",
        "moat_type": "全球第一大公有雲基礎設施規模、自研 Graviton/Trainium 晶片與開發者生態鎖定",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "MEDIUM",
    },
    "COMP_GOOGLE": {
        "entity_scope": "BUSINESS_UNIT",
        "segment_revenue_ratio": 0.15,
        "segment_gross_margin_pct": 56.0,
        "segment_operating_margin_pct": 23.7,
        "scope_note": (
            "Alphabet FY2025 Form 10-K：Google Cloud 部門營收 $58.71B (佔集團總營收約 15%)、"
            "部門營業利益 $13.91B (部門營益率 23.7%)，隔離搜尋與 YouTube 廣告本業"
        ),
        "moat_tier": "WIDE_MOAT",
        "moat_type": "自研 TPU 全棧 AI 算力、搜尋/YouTube 巨額數據護城河與全球海底光纖骨幹網",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "MEDIUM",
    },
    "COMP_META": {
        "entity_scope": "BUSINESS_UNIT",
        "segment_revenue_ratio": 0.35,
        "scope_note": (
            "Meta Platforms AI 算力基礎設施與硬體曝險口徑 (BUSINESS_UNIT, 0.35)：Meta 合併營收逾 98% 為社群廣告且未單列雲端部門；"
            "為與 AWS (0.18)/GCP (0.15)/Azure (0.42) 維持可比性並杜絕將 100% 廣告營收誤作實體半導體曝險，"
            "僅就高度依賴 AI 推薦算力叢集與 Reality Labs 硬體基建之 ~35% 營收口徑計入系統衝擊"
        ),
        "moat_tier": "WIDE_MOAT",
        "moat_type": "逾 32 億日活躍用戶社交圖譜網絡效應、開放運算 (OCP) 自建資料中心與 AI 廣告精準推播",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "MEDIUM",
    },
    "COMP_APPLE": {
        "entity_scope": "BUSINESS_UNIT",
        "segment_revenue_ratio": 0.73,
        "segment_gross_margin_pct": 36.8,
        "segment_operating_margin_pct": 24.5,
        "scope_note": (
            "Apple FY2025 Form 10-K：Hardware Products 實體硬體產品營收佔總營收約 73%，"
            "10-K 明列 Products 毛利率為 36.8% (剔除 75.4% 高毛利 Services 服務訂閱業務，推估硬體營益率 ~24.5%)"
        ),
        "moat_tier": "WIDE_MOAT",
        "moat_type": "iOS/macOS 軟硬體與自研晶片深度閉環生態、高毛利服務訂閱與極強品牌定價權",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "LOW",
    },
    "COMP_TESLA": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "NARROW_MOAT",
        "moat_type": "電動車一體壓鑄規模製造、超級充電網標準、FSD 真實駕駛數據飛輪與 Cortex AI 算力叢集",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "HIGH",
    },

    # --- 擴充 29 家關鍵核心巨頭 (L2 / L4 / L5 / L6 / L7 / L8) ---
    "COMP_TRUMPF": {
        "entity_scope": "BUSINESS_UNIT",
        "segment_revenue_ratio": 0.27,
        "segment_gross_margin_pct": 52.0,
        "segment_operating_margin_pct": 14.0,
        "scope_note": (
            "TRUMPF FY2024/25 年報揭露 EUV 驅動雷射業務 (€724M) 與半導體電子電源業務 (€442M) 合計 €1,166M，"
            "佔集團總營收 €4,329M 之 26.9% (~27%)；EUV 單獨佔此半導體事業部之 62.1% (~62%)，與邊緣曝險完全一致"
        ),
        "moat_tier": "WIDE_MOAT",
        "moat_type": "ASML EUV 微影機高功率二氧化碳驅動雷射放大器全球 100% 獨家供應，極高精密光機電與雷射專利壁壘",
        "geopolitical_status": "EXPORT_CONTROLLED",
        "geopolitical_note": "EUV 驅動雷射系統隨 ASML 微影機受歐盟與德國出口管制審查",
        "capex_cyclicality": "HIGH",
        "high_concentration_customer": {
            "customerName": "艾司摩爾 (ASML)",
            "exposurePct": 62.0,
            "riskNote": "EUV 雷射業務 (€724M) 佔 TRUMPF 半導體事業群 (€1,166M) 之 62.1%，全數綁定 ASML EUV 出貨節奏",
        },
    },
    "COMP_ASMI": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "原子層沉積 (ALD) 全球逾 55% 壟斷與 2nm GAA 奈米片矽鍺磊晶 (Epitaxy) 領先優勢",
        "geopolitical_status": "EXPORT_CONTROLLED",
        "geopolitical_note": "受荷蘭與美國出口管制規則限制最先進 ALD/Epitaxy 設備對中銷售",
        "capex_cyclicality": "HIGH",
        "high_concentration_customer": {
            "customerName": "台積電 (TSMC)",
            "exposurePct": 26.0,
            "riskNote": "先進 GAA ALD 與磊晶設備最大客戶為台積電，佔營收約 26%",
        },
    },
    "COMP_AXCELIS": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "NARROW_MOAT",
        "moat_type": "Purion 系列高能與碳化矽 (SiC) 功率元件高溫離子植入機技術與裝機基數領導地位",
        "geopolitical_status": "EXPORT_CONTROLLED",
        "geopolitical_note": "部分高階離子植入機台對中國特定先進晶圓廠出貨需經美國 BIS 許可",
        "capex_cyclicality": "HIGH",
    },
    "COMP_ADVANTEST": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "V93000 AI GPU/SoC 與 HBM 高速記憶體自動測試機台 (ATE) 全球第一大市佔與軟硬體測試生態鎖定",
        "geopolitical_status": "EXPORT_CONTROLLED",
        "geopolitical_note": "先進 AI SoC 與 HBM 高速測試系統受日本先進半導體設備出口審查",
        "capex_cyclicality": "HIGH",
    },
    "COMP_TERADYNE": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "UltraFLEX SoC/ASIC 自動測試機台與 Advantest 構成全球 >85% ATE 雙寡占壁壘",
        "geopolitical_status": "EXPORT_CONTROLLED",
        "geopolitical_note": "高階 AI 與先進節點自動化測試設備受美國商務部 BIS 出口管制規範",
        "capex_cyclicality": "HIGH",
    },
    "COMP_DISCO": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "晶圓減薄研磨、雷射隱形切割機台 (>70% 全球市佔) 與高毛利鑽石刀輪耗材剃刀刀片商業模式",
        "geopolitical_status": "EXPORT_CONTROLLED",
        "geopolitical_note": "高階先進封裝與碳化矽雷射切割設備受日本出口審查規範",
        "capex_cyclicality": "HIGH",
    },
    "COMP_BESI": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "亞微米級混合鍵合 (Hybrid Bonding) 機台全球領導地位，深度綁定 TSMC SoIC、Intel Foveros 與 HBM4 路線圖",
        "geopolitical_status": "EXPORT_CONTROLLED",
        "geopolitical_note": "先進 3D 混合鍵合設備屬歐盟與美國先進封裝關鍵技術審查範疇",
        "capex_cyclicality": "HIGH",
        "high_concentration_customer": {
            "customerName": "台積電 (TSMC)",
            "exposurePct": 24.0,
            "riskNote": "SoIC 混合鍵合設備高度集中於台積電先進 3D 封裝擴產節奏 (約 24%)",
        },
    },
    "COMP_NAURA": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "NARROW_MOAT",
        "moat_type": "中國最完整前段半導體設備平台 (蝕刻/PVD/CVD/氧化/清洗)，高度受惠中國晶圓廠去美化國產替代",
        "geopolitical_status": "ENTITY_LIST",
        "geopolitical_note": "2024 年 12 月遭美國商務部 BIS 列入實體清單 (Entity List)，為中國設備自主化核心樞紐",
        "capex_cyclicality": "HIGH",
        "high_concentration_customer": {
            "customerName": "中芯國際 (SMIC)",
            "exposurePct": 32.0,
            "riskNote": "中國前段晶圓廠國產替代核心採購方為中芯國際，佔營收約 32%",
        },
    },
    "COMP_HUAWEI_HISILICON": {
        "entity_scope": "INTERNAL_DIVISION",
        "segment_revenue_ratio": 0.0,
        "scope_note": "華為技術有限公司內部晶片設計部門；引用母公司華為 2025 審計年報財務比率供參考，segment_revenue_ratio=0.0 以杜絕與 L8 COMP_HUAWEI_ICT 重複計算",
        "moat_tier": "WIDE_MOAT",
        "moat_type": "昇騰 Ascend AI NPU 晶片與 CANN 軟體棧、麒麟 SoC 設計能力，為中國唯一具備規模化 AI 算力替代能力之晶片核心",
        "geopolitical_status": "ENTITY_LIST",
        "geopolitical_note": "受美國商務部實體清單與 FDPR 全面封鎖台積電與美系 EDA 取得，轉向中芯國際 N+2 國產代工",
        "capex_cyclicality": "MEDIUM",
        "high_concentration_customer": {
            "customerName": "華為技術 (Huawei 內部專屬)",
            "exposurePct": 100.0,
            "riskNote": "100% 內部供應華為昇騰 AI 算力叢集與終端硬體，無外部營收",
        },
    },
    "COMP_STM": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "is_idm": True,
        "moat_tier": "NARROW_MOAT",
        "moat_type": "車用碳化矽 (SiC) 牽引逆變器功率模組先發優勢、STM32 龐大開發者生態與歐洲 200mm SiC 垂直產能",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "HIGH",
    },
    "COMP_NXP": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "is_idm": True,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "全球車用微控制器 (S32)、77GHz 雷達與安全 NFC 晶片龍頭，具備長車規認證週期與極高客戶轉換成本",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "MEDIUM",
    },
    "COMP_ONSEMI": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "is_idm": True,
        "moat_tier": "NARROW_MOAT",
        "moat_type": "垂直整合 EliteSiC 碳化矽長晶至封裝產能、車用 ADAS 影像感測器與 AI 資料中心智慧電源級",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "HIGH",
    },
    "COMP_WOLFSPEED": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "is_idm": True,
        "scope_note": "2025 年 9 月 29 日完成預先包裝 Chapter 11 債務重整 (削減約 70% 債務) 後重新出發，聚焦 200mm SiC 基板與功率元件量產",
        "moat_tier": "NARROW_MOAT",
        "moat_type": "200mm (8吋) 碳化矽單晶基板昇華長晶專利積累與美國本土寬能隙功率半導體戰略產能",
        "geopolitical_status": "CHIPS_ACT_BENEFICIARY",
        "geopolitical_note": "與美國商務部簽署 CHIPS Act 初步補助條款支持北卡羅來納與紐約 200mm SiC 晶圓廠",
        "capex_cyclicality": "HIGH",
    },
    "COMP_FORMFACTOR": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "全球第一大先進 MEMS 晶圓探針卡供應商，主導 HBM/DRAM 高密度細間距晶圓測試消耗性介面",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "MEDIUM",
        "high_concentration_customer": {
            "customerName": "SK海力士 (SK Hynix)",
            "exposurePct": 22.0,
            "riskNote": "HBM/DRAM MEMS 探針卡最大客戶為 SK 海力士，佔營收約 22%",
        },
    },
    "COMP_MPI": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "高電流 AI GPU/ASIC 垂直探針卡 (VPC/MEMS) 自製探針頭與高低溫工程探針台垂直整合優勢",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "MEDIUM",
        "high_concentration_customer": {
            "customerName": "京元電子 (KYEC)",
            "exposurePct": 24.0,
            "riskNote": "AI GPU 高階垂直探針卡出貨高度連動京元電等台灣專業測試代工夥伴 (約 24%)",
        },
    },
    "COMP_PTI": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "NARROW_MOAT",
        "moat_type": "全球最大專業記憶體 OSAT 規模與 FOPLP 面板級扇出型先進封裝先發量產能力",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "MEDIUM",
        "high_concentration_customer": {
            "customerName": "鎧俠 (Kioxia)",
            "exposurePct": 28.0,
            "riskNote": "記憶體封測業務與鎧俠、美光等少數記憶體巨頭高度連動",
        },
    },
    "COMP_JCET": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "NARROW_MOAT",
        "moat_type": "全球第三大 OSAT、併購星科金朋 (STATS ChipPAC) 與晟碟上海廠建立高階 XDFOI Chiplet 封裝規模",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "MEDIUM",
    },
    "COMP_SAMSUNG_MEMORY": {
        "entity_scope": "BUSINESS_UNIT",
        "segment_revenue_ratio": 0.30,
        "segment_gross_margin_pct": 48.0,
        "segment_operating_margin_pct": 30.0,
        "scope_note": (
            "三星記憶體事業部 (DRAM/HBM/3D NAND) 佔三星電子 (005930.KS) 合併營收約 30% "
            "(FY2025 DS 部門營收 KRW 130.1T / 營業利益 KRW 24.9T，Q4 營益率飆升至 37.3%，與 COMP_SAMSUNG_FOUNDRY 之 10% 合計 40%，杜絕重複計算)"
        ),
        "is_idm": True,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "全球最大 DRAM 與 3D NAND 產能規模、先進 1c DRAM 與次世代 HBM4 一體化製造實力",
        "geopolitical_status": "EXPORT_CONTROLLED",
        "geopolitical_note": "受美國商務部 BIS 針對 HBM2 及以上高頻寬記憶體之對中出口管制規範",
        "capex_cyclicality": "HIGH",
    },
    "COMP_KIOXIA": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "is_idm": True,
        "moat_tier": "NARROW_MOAT",
        "moat_type": "BiCS FLASH 3D NAND 發明者與四日市/北上超大型合資晶圓廠規模經濟 (2024 年 12 月 TSE 上市)",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "HIGH",
        "high_concentration_customer": {
            "customerName": "閃迪 (SanDisk 合資夥伴)",
            "exposurePct": 28.0,
            "riskNote": "與 SanDisk 共享四日市/北上 3D NAND 合資晶圓廠與共同研發成本，晶圓配額綁定約 28%",
        },
    },
    "COMP_SANDISK": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "is_idm": True,
        "scope_note": "2025 年 2 月 24 日自 Western Digital (WDC) 完成免稅分拆獨立於 NASDAQ 掛牌 (SNDK)，為 100% 純快閃記憶體 (NAND/eSSD) 企業",
        "moat_tier": "NARROW_MOAT",
        "moat_type": "與鎧俠深度合資共享四日市/北上 3D NAND 產能、CBA 晶圓鍵合技術與企業級 AI SSD 品牌市佔",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "HIGH",
    },
    "COMP_YMTC": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "is_idm": True,
        "moat_tier": "NARROW_MOAT",
        "moat_type": "原創 Xtacking 3D NAND 晶圓鍵合架構與高層數快閃記憶體國產自主量產能力",
        "geopolitical_status": "ENTITY_LIST",
        "geopolitical_note": "自 2022 年 12 月起名列美國商務部實體清單 (Entity List)，全面受限取得美系先進製程設備",
        "capex_cyclicality": "HIGH",
        "high_concentration_customer": {
            "customerName": "華為技術 (Huawei)",
            "exposurePct": 30.0,
            "riskNote": "中國境內手機與企業儲存國產替代核心大客戶為華為，佔營收約 30%",
        },
    },
    "COMP_CXMT": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "is_idm": True,
        "moat_tier": "NARROW_MOAT",
        "moat_type": "中國最大 DRAM 記憶體 IDM 廠 (DDR5/LPDDR5X/HBM 佈局)，2026 年 7 月於上交所科創板上市 (688825.SS)",
        "geopolitical_status": "EXPORT_CONTROLLED",
        "geopolitical_note": "面臨美國商務部先進 DRAM 設備 (18nm 以下) 出口管制與美國國防授權法 (NDAA) 政府採購限制",
        "capex_cyclicality": "HIGH",
        "high_concentration_customer": {
            "customerName": "華為技術 (Huawei)",
            "exposurePct": 32.0,
            "riskNote": "中國國產 DRAM 核心戰略客戶為華為手機與昇騰伺服器，佔營收約 32%",
        },
    },
    "COMP_COHERENT": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "垂直整合磷化銦 (InP) 雷射晶圓廠、800G/1.6T AI 光收發模組與工業雷射光學專利群",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "MEDIUM",
    },
    "COMP_LUMENTUM": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "200G/lane EML 與 CPO 連續波雷射晶片稀缺產能及 AI 叢集全光交換機 (OCS) 技術壁壘",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "MEDIUM",
        "high_concentration_customer": {
            "customerName": "谷歌 / 超大規模雲端客戶 (Google & CSPs)",
            "exposurePct": 26.0,
            "riskNote": "雲端光交換機與高階 EML 雷射高度集中於少數超大規模 AI 資料中心巨頭",
        },
    },
    "COMP_AMPHENOL": {
        "entity_scope": "BUSINESS_UNIT",
        "segment_revenue_ratio": 0.52,
        "segment_gross_margin_pct": 39.0,
        "segment_operating_margin_pct": 31.1,
        "scope_note": (
            "Amphenol FY2025 Form 10-K 揭露 Communications Solutions 部門 (IT Datacom + Communications Networks) "
            "佔合併淨銷售額 52.2%，部門營業利益率達 31.1% ($3,746.6M OI)，隔離航太國防與傳統工業連接器業務"
        ),
        "moat_tier": "WIDE_MOAT",
        "moat_type": "224G PAM4 超高速銅纜背板 (NVL72 Cable Cartridge) 與資料中心高速互連規格主導及卓越併購整合能力",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "LOW",
    },
    "COMP_INNOLIGHT": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "全球第一大 800G/1.6T 光收發模組大規模良率製造、矽光子佈局與泰國/中國雙產能敏捷交付",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "MEDIUM",
        "high_concentration_customer": {
            "customerName": "谷歌 (Google Cloud)",
            "exposurePct": 28.0,
            "riskNote": "第一大客戶 Google 約佔 28%，前三大北美 AI 雲端巨頭 (Google/AWS/NVIDIA) 合計逾半",
        },
    },
    "COMP_LITEON": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "NARROW_MOAT",
        "moat_type": "全球前二大 AI 伺服器大功率 Power Shelf、BBU 備援電池模組與機櫃電力整合認證資格",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "LOW",
    },
    "COMP_CELESTICA": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "NARROW_MOAT",
        "moat_type": "超大規模雲端 800G 乙太網交換機與客製化 AI ASIC (TPU/Trainium) 系統整合設計代工領先地位",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "MEDIUM",
        "high_concentration_customer": {
            "customerName": "谷歌 (Google Cloud)",
            "exposurePct": 32.0,
            "riskNote": "最大單一客戶 Google 約佔 32% (前兩大 Google + AWS 合計約 58%)，高度連動雲端資本支出",
        },
    },
    "COMP_HUAWEI_ICT": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "全棧自主可控 ICT 系統、鴻蒙作業系統、昇騰 AI 算力叢集與逾 20% 營收等級超高研發投入護城河",
        "geopolitical_status": "ENTITY_LIST",
        "geopolitical_note": "自 2019 年 5 月名列美國商務部實體清單，推動中國本土半導體全鏈去美化生態系",
        "capex_cyclicality": "MEDIUM",
    },
}

# ==============================================================================
# 2. 非公開/已下市企業之可驗證年報策展財報基準 (annual_report_curated)
# ==============================================================================
CURATED_ANNUAL_REPORT_DATA: Dict[str, Dict[str, Any]] = {
    "COMP_CARL_ZEISS": {
        "exchange": "PRIVATE",
        "market_cap_usd_bil": 25.0,  # Implied valuation benchmark (ASML paid €1B for 24.9% in 2016; SMT revenue grew ~4x since)
        "annual_revenue_usd_bil": 4.45,
        "gross_margin_pct": 54.0,
        "operating_margin_pct": 26.5,
        "rd_intensity_pct": 16.0,
        "inventory_days": 145.0,
        "capex_intensity_pct": 12.5,
        "fiscal_period": "FY2024/25",
        "source_note": (
            "Carl Zeiss AG FY2024/25 Annual Report (Semiconductor Manufacturing Technology segment revenue ~€4.1B / ~$4.45B USD; "
            "private foundation-owned Carl-Zeiss-Stiftung, ASML holds 24.9% stake in Carl Zeiss SMT GmbH)."
        ),
    },
    "COMP_JSR": {
        "exchange": "TSE (Delisted 2024)",
        "market_cap_usd_bil": 5.9,  # JIC tender offer enterprise/equity valuation ~¥909B
        "annual_revenue_usd_bil": 2.65,
        "gross_margin_pct": 34.8,
        "operating_margin_pct": 10.2,
        "rd_intensity_pct": 8.5,
        "inventory_days": 115.0,
        "capex_intensity_pct": 9.5,
        "fiscal_period": "FY2024 (Mar 2024)",
        "source_note": (
            "Delisted from TSE on June 25, 2024 following Japan Investment Corporation (JIC) tender offer (~¥909B). "
            "Financials curated from final public FY2024 Annual Securities Report (Yukashoken Hokokusho, ended Mar 31, 2024)."
        ),
    },
    "COMP_SHINKO": {
        "exchange": "TSE (Delisted 2025)",
        "market_cap_usd_bil": 4.5,  # JIC Capital consortium acquisition ~¥685B
        "annual_revenue_usd_bil": 1.40,
        "gross_margin_pct": 26.5,
        "operating_margin_pct": 13.8,
        "rd_intensity_pct": 4.8,
        "inventory_days": 82.0,
        "capex_intensity_pct": 28.5,
        "fiscal_period": "FY2024/25",
        "source_note": (
            "Delisted from TSE in 2025 following JIC Capital / Dai Nippon Printing / Mitsui Chemicals tender offer (~¥685B). "
            "Financials curated from Shinko Electric Industries final public Annual Report (FY2024 ended Mar 31, 2024)."
        ),
    },
    "COMP_ALPHAWAVE": {
        "exchange": "LSE (Delisted 2025)",
        "market_cap_usd_bil": 2.4,  # Qualcomm acquisition valuation ~$2.4B (announced June 2025)
        "annual_revenue_usd_bil": 0.31,
        "gross_margin_pct": 51.5,
        "operating_margin_pct": -5.2,
        "rd_intensity_pct": 34.0,
        "inventory_days": 38.0,
        "capex_intensity_pct": 6.5,
        "fiscal_period": "FY2024",
        "source_note": (
            "Acquired by Qualcomm (~$2.4B deal announced June 2025) and delisted from LSE. "
            "Financials curated from Alphawave IP Group plc FY2024 Annual Report ($307.6M revenue)."
        ),
    },
    "COMP_TRUMPF": {
        "exchange": "PRIVATE",
        "market_cap_usd_bil": 9.5,  # Implied private enterprise benchmark (~2.0x FY24/25 revenue €4.33B / EUV strategic premium)
        "annual_revenue_usd_bil": 4.71,  # €4,329M / 0.92 EUR per USD
        "gross_margin_pct": 46.0,  # HGB material cost ratio ~54% -> value-added gross margin ~46%
        "operating_margin_pct": 5.3,  # Adjusted EBIT €230M / €4,329M = 5.3% (reported EBIT €59M = 1.4% incl. restructuring)
        "rd_intensity_pct": 12.0,  # €519M / €4,329M = 11.99%
        "inventory_days": 120.0,
        "capex_intensity_pct": 3.35,  # €145M operating investing outflow / €4,329M = 3.35%
        "fiscal_period": "FY2024/25 (Ended Jun 2025)",
        "source_note": (
            "TRUMPF SE + Co. KG FY2024/25 Annual Report (ended June 30, 2025): Group sales €4,329M (~$4.71B), "
            "R&D €519M (12.0%), Adjusted EBIT €230M (5.3%; reported EBIT €59M / 1.4% after restructuring), "
            "CapEx €145M (3.35%). EUV (€724M) + Electronics (€442M) = 26.9% of group sales. Privately held family-owned."
        ),
    },
    "COMP_HUAWEI_HISILICON": {
        "exchange": "PRIVATE",
        "market_cap_usd_bil": 180.0,  # Parent Huawei Group employee-owned benchmark
        "annual_revenue_usd_bil": 123.21,  # Parent Huawei FY2025 CNY 880.94B / 7.15 (ratio=0.0 isolates VAaR)
        "gross_margin_pct": 46.35,  # CNY 408.30B / CNY 880.94B = 46.35%
        "operating_margin_pct": 11.0,  # CNY 96.94B / CNY 880.94B = 11.00%
        "rd_intensity_pct": 21.83,  # CNY 192.31B / CNY 880.94B = 21.83%
        "inventory_days": 85.0,
        "capex_intensity_pct": 5.5,
        "fiscal_period": "FY2025 (Audited IFRS)",
        "source_note": (
            "Curated from parent Huawei Investment & Holding Co., Ltd. FY2025 Audited Annual Report (CNY 880.94B revenue, "
            "46.3% gross margin, 11.0% operating margin, CNY 192.31B / 21.8% R&D). "
            "HiSilicon is a 100% captive internal division (segment_revenue_ratio=0.0) to prevent double-counting with COMP_HUAWEI_ICT."
        ),
    },
    "COMP_HUAWEI_ICT": {
        "exchange": "PRIVATE",
        "market_cap_usd_bil": 180.0,  # Employee-owned private benchmark (Equity CNY 600.1B, Net Profit CNY 68.0B)
        "annual_revenue_usd_bil": 123.21,  # CNY 880,941M / 7.15
        "gross_margin_pct": 46.35,  # CNY 408,298M / CNY 880,941M = 46.35%
        "operating_margin_pct": 11.0,  # CNY 96,937M / CNY 880,941M = 11.00%
        "rd_intensity_pct": 21.83,  # CNY 192,310M / CNY 880,941M = 21.83%
        "inventory_days": 85.0,
        "capex_intensity_pct": 5.5,
        "fiscal_period": "FY2025 (Audited IFRS)",
        "source_note": (
            "Huawei Investment & Holding Co., Ltd. FY2025 Audited Annual Report (IFRS): Revenue CNY 880.94B (~$123.21B), "
            "Gross Profit CNY 408.30B (46.35%), Operating Profit CNY 96.94B (11.0%), Net Profit CNY 68.0B, "
            "R&D CNY 192.31B (21.83%), Total Assets CNY 1,334.93B, Equity CNY 600.12B."
        ),
    },
    "COMP_YMTC": {
        "exchange": "PRIVATE (STAR IPO Filed)",
        "market_cap_usd_bil": 36.4,  # Pre-IPO valuation benchmark ~RMB 260B (range RMB 200B-330B)
        "annual_revenue_usd_bil": 8.84,  # FY2025 RMB 63.185B / 7.15
        "gross_margin_pct": 35.3,  # FY2025 audited consolidated gross margin 35.30%
        "operating_margin_pct": 23.5,  # FY2025 net profit RMB 14.211B (22.5% net margin -> ~23.5% operating margin)
        "rd_intensity_pct": 8.84,  # FY2025 R&D RMB 5.585B / RMB 63.185B = 8.84%
        "inventory_days": 110.0,
        "capex_intensity_pct": 33.0,  # Heavy 3D NAND fab expansion (RMB 20.8B fab upgrade plan in IPO prospectus)
        "fiscal_period": "FY2025 (STAR Prospectus)",
        "source_note": (
            "Curated from Changcun Holdings / YMTC SSE STAR Market IPO Prospectus (filed Aug 2026, audited FY2025): "
            "Revenue RMB 63.185B (~$8.84B), Gross Margin 35.30%, Net Profit RMB 14.211B (22.5%), "
            "R&D RMB 5.585B (8.84% of revenue). Pre-IPO implied valuation ~RMB 260B."
        ),
    },
}

# 非公開/已下市企業 3Y 年度財報歷史面板 (取自各公司公開年報/招股書，供跨景氣週期利潤率與歷史面板表使用)
CURATED_ANNUAL_HISTORY: Dict[str, List[Dict[str, Any]]] = {
    "COMP_CARL_ZEISS": [
        {"fiscal_year": 2025, "fiscal_period_end": "2025-09-30", "annual_revenue_usd_bil": 4.45, "gross_margin_pct": 54.0, "operating_margin_pct": 26.5, "rd_intensity_pct": 16.0, "capex_intensity_pct": 12.5, "da_intensity_pct": 6.5, "inventory_days": 145.0, "data_source": "annual_report_curated"},
        {"fiscal_year": 2024, "fiscal_period_end": "2024-09-30", "annual_revenue_usd_bil": 4.48, "gross_margin_pct": 54.0, "operating_margin_pct": 26.5, "rd_intensity_pct": 15.8, "capex_intensity_pct": 12.0, "da_intensity_pct": 6.2, "inventory_days": 142.0, "data_source": "annual_report_curated"},
        {"fiscal_year": 2023, "fiscal_period_end": "2023-09-30", "annual_revenue_usd_bil": 3.86, "gross_margin_pct": 53.5, "operating_margin_pct": 25.5, "rd_intensity_pct": 15.5, "capex_intensity_pct": 11.5, "da_intensity_pct": 6.0, "inventory_days": 138.0, "data_source": "annual_report_curated"},
    ],
    "COMP_JSR": [
        {"fiscal_year": 2024, "fiscal_period_end": "2024-03-31", "annual_revenue_usd_bil": 2.51, "gross_margin_pct": 34.8, "operating_margin_pct": 10.2, "rd_intensity_pct": 8.5, "capex_intensity_pct": 9.5, "da_intensity_pct": 6.8, "inventory_days": 115.0, "data_source": "annual_report_curated"},
        {"fiscal_year": 2023, "fiscal_period_end": "2023-03-31", "annual_revenue_usd_bil": 2.64, "gross_margin_pct": 35.1, "operating_margin_pct": 7.9, "rd_intensity_pct": 8.2, "capex_intensity_pct": 9.0, "da_intensity_pct": 6.5, "inventory_days": 112.0, "data_source": "annual_report_curated"},
        {"fiscal_year": 2022, "fiscal_period_end": "2022-03-31", "annual_revenue_usd_bil": 2.20, "gross_margin_pct": 36.2, "operating_margin_pct": 12.8, "rd_intensity_pct": 8.0, "capex_intensity_pct": 8.5, "da_intensity_pct": 6.3, "inventory_days": 105.0, "data_source": "annual_report_curated"},
    ],
    "COMP_SHINKO": [
        {"fiscal_year": 2024, "fiscal_period_end": "2024-03-31", "annual_revenue_usd_bil": 1.40, "gross_margin_pct": 26.5, "operating_margin_pct": 13.8, "rd_intensity_pct": 4.8, "capex_intensity_pct": 28.5, "da_intensity_pct": 12.5, "inventory_days": 82.0, "data_source": "annual_report_curated"},
        {"fiscal_year": 2023, "fiscal_period_end": "2023-03-31", "annual_revenue_usd_bil": 1.35, "gross_margin_pct": 25.8, "operating_margin_pct": 11.8, "rd_intensity_pct": 4.6, "capex_intensity_pct": 26.0, "da_intensity_pct": 11.8, "inventory_days": 80.0, "data_source": "annual_report_curated"},
        {"fiscal_year": 2022, "fiscal_period_end": "2022-03-31", "annual_revenue_usd_bil": 1.85, "gross_margin_pct": 35.0, "operating_margin_pct": 26.7, "rd_intensity_pct": 4.2, "capex_intensity_pct": 19.5, "da_intensity_pct": 9.5, "inventory_days": 72.0, "data_source": "annual_report_curated"},
    ],
    "COMP_ALPHAWAVE": [
        {"fiscal_year": 2024, "fiscal_period_end": "2024-12-31", "annual_revenue_usd_bil": 0.31, "gross_margin_pct": 51.5, "operating_margin_pct": -5.2, "rd_intensity_pct": 34.0, "capex_intensity_pct": 6.5, "da_intensity_pct": 8.0, "inventory_days": 38.0, "data_source": "annual_report_curated"},
        {"fiscal_year": 2023, "fiscal_period_end": "2023-12-31", "annual_revenue_usd_bil": 0.32, "gross_margin_pct": 57.5, "operating_margin_pct": -1.5, "rd_intensity_pct": 31.0, "capex_intensity_pct": 6.0, "da_intensity_pct": 7.5, "inventory_days": 35.0, "data_source": "annual_report_curated"},
        {"fiscal_year": 2022, "fiscal_period_end": "2022-12-31", "annual_revenue_usd_bil": 0.19, "gross_margin_pct": 72.0, "operating_margin_pct": 12.0, "rd_intensity_pct": 28.0, "capex_intensity_pct": 5.0, "da_intensity_pct": 6.5, "inventory_days": 22.0, "data_source": "annual_report_curated"},
    ],
    "COMP_TRUMPF": [
        {"fiscal_year": 2025, "fiscal_period_end": "2025-06-30", "annual_revenue_usd_bil": 4.71, "gross_margin_pct": 46.0, "operating_margin_pct": 5.3, "rd_intensity_pct": 12.0, "capex_intensity_pct": 3.35, "da_intensity_pct": 4.8, "inventory_days": 120.0, "data_source": "annual_report_curated"},
        {"fiscal_year": 2024, "fiscal_period_end": "2024-06-30", "annual_revenue_usd_bil": 5.62, "gross_margin_pct": 46.5, "operating_margin_pct": 9.7, "rd_intensity_pct": 10.5, "capex_intensity_pct": 4.2, "da_intensity_pct": 4.4, "inventory_days": 116.0, "data_source": "annual_report_curated"},
        {"fiscal_year": 2023, "fiscal_period_end": "2023-06-30", "annual_revenue_usd_bil": 5.83, "gross_margin_pct": 47.0, "operating_margin_pct": 11.5, "rd_intensity_pct": 9.8, "capex_intensity_pct": 4.5, "da_intensity_pct": 4.2, "inventory_days": 112.0, "data_source": "annual_report_curated"},
    ],
    "COMP_HUAWEI_HISILICON": [
        {"fiscal_year": 2025, "fiscal_period_end": "2025-12-31", "annual_revenue_usd_bil": 123.21, "gross_margin_pct": 46.35, "operating_margin_pct": 11.0, "rd_intensity_pct": 21.83, "capex_intensity_pct": 5.5, "da_intensity_pct": 4.2, "inventory_days": 85.0, "data_source": "annual_report_curated"},
        {"fiscal_year": 2024, "fiscal_period_end": "2024-12-31", "annual_revenue_usd_bil": 120.57, "gross_margin_pct": 44.38, "operating_margin_pct": 9.21, "rd_intensity_pct": 20.8, "capex_intensity_pct": 5.2, "da_intensity_pct": 4.1, "inventory_days": 88.0, "data_source": "annual_report_curated"},
        {"fiscal_year": 2023, "fiscal_period_end": "2023-12-31", "annual_revenue_usd_bil": 98.49, "gross_margin_pct": 46.20, "operating_margin_pct": 14.83, "rd_intensity_pct": 23.4, "capex_intensity_pct": 4.8, "da_intensity_pct": 4.0, "inventory_days": 92.0, "data_source": "annual_report_curated"},
    ],
    "COMP_HUAWEI_ICT": [
        {"fiscal_year": 2025, "fiscal_period_end": "2025-12-31", "annual_revenue_usd_bil": 123.21, "gross_margin_pct": 46.35, "operating_margin_pct": 11.0, "rd_intensity_pct": 21.83, "capex_intensity_pct": 5.5, "da_intensity_pct": 4.2, "inventory_days": 85.0, "data_source": "annual_report_curated"},
        {"fiscal_year": 2024, "fiscal_period_end": "2024-12-31", "annual_revenue_usd_bil": 120.57, "gross_margin_pct": 44.38, "operating_margin_pct": 9.21, "rd_intensity_pct": 20.8, "capex_intensity_pct": 5.2, "da_intensity_pct": 4.1, "inventory_days": 88.0, "data_source": "annual_report_curated"},
        {"fiscal_year": 2023, "fiscal_period_end": "2023-12-31", "annual_revenue_usd_bil": 98.49, "gross_margin_pct": 46.20, "operating_margin_pct": 14.83, "rd_intensity_pct": 23.4, "capex_intensity_pct": 4.8, "da_intensity_pct": 4.0, "inventory_days": 92.0, "data_source": "annual_report_curated"},
    ],
    "COMP_YMTC": [
        {"fiscal_year": 2025, "fiscal_period_end": "2025-12-31", "annual_revenue_usd_bil": 8.84, "gross_margin_pct": 35.3, "operating_margin_pct": 23.5, "rd_intensity_pct": 8.84, "capex_intensity_pct": 33.0, "da_intensity_pct": 18.0, "inventory_days": 110.0, "data_source": "annual_report_curated"},
        {"fiscal_year": 2024, "fiscal_period_end": "2024-12-31", "annual_revenue_usd_bil": 5.94, "gross_margin_pct": 30.0, "operating_margin_pct": 18.0, "rd_intensity_pct": 10.5, "capex_intensity_pct": 35.0, "da_intensity_pct": 19.5, "inventory_days": 118.0, "data_source": "annual_report_curated"},
        {"fiscal_year": 2023, "fiscal_period_end": "2023-12-31", "annual_revenue_usd_bil": 2.62, "gross_margin_pct": 22.0, "operating_margin_pct": 8.0, "rd_intensity_pct": 14.0, "capex_intensity_pct": 40.0, "da_intensity_pct": 21.0, "inventory_days": 130.0, "data_source": "annual_report_curated"},
    ],
}

# 次要欄位年報備援 (僅當 yfinance 即時抓取成功，但特定損益/資產負債表細項如 R&D 或 DIO 未被 Yahoo 結構化解析時啟用)
SECONDARY_FIELD_CURATED_FALLBACKS: Dict[str, Dict[str, float]] = {
    "COMP_AJINOMOTO": {"rd_intensity_pct": 1.8, "inventory_days": 82.0, "capex_intensity_pct": 6.2, "da_intensity_pct": 5.0},
    "COMP_HOYA": {"rd_intensity_pct": 3.9, "inventory_days": 95.0, "capex_intensity_pct": 7.5, "da_intensity_pct": 6.8},
    "COMP_SHIN_ETSU": {"rd_intensity_pct": 3.5, "inventory_days": 118.0, "capex_intensity_pct": 15.0},
    "COMP_SUMCO": {"rd_intensity_pct": 4.5, "inventory_days": 115.0, "capex_intensity_pct": 38.0},
    "COMP_GLOBALWAFERS": {"rd_intensity_pct": 3.8, "inventory_days": 85.0, "capex_intensity_pct": 42.0},
    "COMP_TOK": {"rd_intensity_pct": 7.5, "inventory_days": 95.0, "capex_intensity_pct": 12.0},
    "COMP_STELLA_CHEMIFA": {"rd_intensity_pct": 4.2, "inventory_days": 78.0, "capex_intensity_pct": 8.5},
    "COMP_DUPONT": {"rd_intensity_pct": 7.2, "inventory_days": 95.0, "capex_intensity_pct": 6.5},
    "COMP_LINDE": {"rd_intensity_pct": 0.5, "inventory_days": 42.0, "capex_intensity_pct": 13.5},
    "COMP_AIR_LIQUIDE": {"rd_intensity_pct": 1.2, "inventory_days": 38.0, "capex_intensity_pct": 14.0},
    "COMP_LASERTEC": {"rd_intensity_pct": 5.5, "inventory_days": 290.0, "capex_intensity_pct": 3.5},
    "COMP_SCREEN": {"rd_intensity_pct": 6.0, "inventory_days": 135.0, "capex_intensity_pct": 5.5},
    "COMP_NIKON": {"rd_intensity_pct": 9.2, "inventory_days": 165.0, "capex_intensity_pct": 5.0},
    "COMP_SIEMENS_EDA": {"rd_intensity_pct": 8.1, "inventory_days": 78.0, "capex_intensity_pct": 3.2},
    "COMP_EMEMORY": {"rd_intensity_pct": 34.0, "inventory_days": 0.0, "capex_intensity_pct": 3.0},
    "COMP_IBIDEN": {"rd_intensity_pct": 5.2, "inventory_days": 68.0, "capex_intensity_pct": 24.0},
    "COMP_MURATA": {"rd_intensity_pct": 8.0, "inventory_days": 132.0, "capex_intensity_pct": 12.0},
    "COMP_YAGEO": {"rd_intensity_pct": 3.2, "inventory_days": 115.0, "capex_intensity_pct": 7.5},
    "COMP_VERTIV": {"rd_intensity_pct": 4.6, "inventory_days": 82.0, "capex_intensity_pct": 2.6},
    "COMP_AURAS": {"rd_intensity_pct": 5.5, "inventory_days": 72.0, "capex_intensity_pct": 7.0},
    "COMP_CCI": {"rd_intensity_pct": 4.2, "inventory_days": 62.0, "capex_intensity_pct": 6.5},
    "COMP_DELTA_ELEC": {"rd_intensity_pct": 8.8, "inventory_days": 86.0, "capex_intensity_pct": 7.5},
    "COMP_KING_SLIDE": {"rd_intensity_pct": 5.0, "inventory_days": 95.0, "capex_intensity_pct": 8.0},
    "COMP_LARGAN": {"rd_intensity_pct": 8.5, "inventory_days": 75.0, "capex_intensity_pct": 14.0},
    "COMP_FOXCONN": {"rd_intensity_pct": 1.8, "inventory_days": 45.0, "capex_intensity_pct": 2.0},
    "COMP_QUANTA": {"rd_intensity_pct": 2.0, "inventory_days": 58.0, "capex_intensity_pct": 1.2},
    "COMP_WISTRON": {"rd_intensity_pct": 2.4, "inventory_days": 52.0, "capex_intensity_pct": 1.8},
    "COMP_WIWYNN": {"rd_intensity_pct": 1.9, "inventory_days": 60.0, "capex_intensity_pct": 1.0},
    "COMP_PEGATRON": {"rd_intensity_pct": 1.6, "inventory_days": 48.0, "capex_intensity_pct": 1.5},
    "COMP_AMAZON": {"rd_intensity_pct": 13.8, "inventory_days": 38.0, "capex_intensity_pct": 13.0},
    "COMP_GOOGLE": {"rd_intensity_pct": 14.1, "inventory_days": 14.0, "capex_intensity_pct": 15.0},
    "COMP_META": {"rd_intensity_pct": 26.5, "inventory_days": 0.0, "capex_intensity_pct": 23.5},
    "COMP_APPLE": {"rd_intensity_pct": 8.0, "inventory_days": 12.0, "capex_intensity_pct": 2.5},
    "COMP_APPLE_SILICON": {"rd_intensity_pct": 8.0, "inventory_days": 12.0, "capex_intensity_pct": 2.5},
    "COMP_TESLA": {"rd_intensity_pct": 4.6, "inventory_days": 65.0, "capex_intensity_pct": 11.5},
    "COMP_SK_HYNIX": {"rd_intensity_pct": 8.0, "inventory_days": 145.0, "capex_intensity_pct": 28.0},
    "COMP_SAMSUNG_FOUNDRY": {"rd_intensity_pct": 10.5, "inventory_days": 95.0, "capex_intensity_pct": 16.5},
    "COMP_ASE_GROUP": {"rd_intensity_pct": 4.5, "inventory_days": 55.0, "capex_intensity_pct": 12.0},
    "COMP_KYEC": {"rd_intensity_pct": 4.0, "inventory_days": 22.0, "capex_intensity_pct": 28.0},
    "COMP_UNIMICRON": {"rd_intensity_pct": 5.2, "inventory_days": 65.0, "capex_intensity_pct": 22.0},
    "COMP_NAN_YA_PCB": {"rd_intensity_pct": 4.5, "inventory_days": 62.0, "capex_intensity_pct": 18.0},
    # 擴充企業之年報策展次要欄位備援 (針對 Yahoo 未拆列 R&D 之日股/美股)
    "COMP_ADVANTEST": {"rd_intensity_pct": 10.1, "inventory_days": 145.0, "capex_intensity_pct": 5.5},
    "COMP_DISCO": {"rd_intensity_pct": 7.3, "inventory_days": 180.0, "capex_intensity_pct": 9.0},
    "COMP_AMPHENOL": {"rd_intensity_pct": 2.8, "inventory_days": 82.0, "capex_intensity_pct": 4.2},
    "COMP_KIOXIA": {"rd_intensity_pct": 7.8, "inventory_days": 115.0, "capex_intensity_pct": 22.0},
    "COMP_SAMSUNG_MEMORY": {"rd_intensity_pct": 10.5, "inventory_days": 95.0, "capex_intensity_pct": 16.5},
    "COMP_SANDISK": {"rd_intensity_pct": 11.5, "inventory_days": 110.0, "capex_intensity_pct": 10.0},
    "COMP_ASMI": {"rd_intensity_pct": 14.5, "inventory_days": 115.0, "capex_intensity_pct": 6.5},
    "COMP_BESI": {"rd_intensity_pct": 10.2, "inventory_days": 130.0, "capex_intensity_pct": 4.5},
    "COMP_CXMT": {"rd_intensity_pct": 12.0, "inventory_days": 110.0, "capex_intensity_pct": 35.0},
    "COMP_NAURA": {"rd_intensity_pct": 13.5, "inventory_days": 220.0, "capex_intensity_pct": 8.0},
    "COMP_JCET": {"rd_intensity_pct": 5.0, "inventory_days": 55.0, "capex_intensity_pct": 14.0},
    "COMP_INNOLIGHT": {"rd_intensity_pct": 5.5, "inventory_days": 95.0, "capex_intensity_pct": 8.0},
    "COMP_LITEON": {"rd_intensity_pct": 4.5, "inventory_days": 65.0, "capex_intensity_pct": 4.0},
    "COMP_MPI": {"rd_intensity_pct": 11.0, "inventory_days": 150.0, "capex_intensity_pct": 10.0},
    "COMP_PTI": {"rd_intensity_pct": 3.5, "inventory_days": 45.0, "capex_intensity_pct": 16.0},
}


def _safe_float(val: Any) -> Optional[float]:
    if val is None:
        return None
    try:
        f = float(val)
        if math.isnan(f) or math.isinf(f):
            return None
        return f
    except (TypeError, ValueError):
        return None


VALUATION_NULLABLE_KEYS: Tuple[str, ...] = (
    "share_price_local",
    "price_currency",
    "week_52_high",
    "week_52_low",
    "price_52w_position_pct",
    "trailing_pe",
    "forward_pe",
    "ev_to_ebitda",
    "ev_to_sales",
    "beta",
)

VALUATION_NUMERIC_KEYS: Tuple[str, ...] = (
    "share_price_local",
    "week_52_high",
    "week_52_low",
    "price_52w_position_pct",
    "trailing_pe",
    "forward_pe",
    "ev_to_ebitda",
    "ev_to_sales",
    "beta",
)

DEFAULT_STRICT_GATE_MIN_LIVE = 85


def _bounded_float(val: Any, max_abs: float = 1e6, decimals: int = 2) -> Optional[float]:
    f = _safe_float(val)
    if f is None or abs(f) > max_abs:
        return None
    return round(f, decimals)


def resolve_valuation_scope(
    data_source: str,
    ticker: Optional[str],
    entity_scope: str,
    node_id: Optional[str] = None,
) -> str:
    """
    股權估值口徑嚴格防呆規則：
    - 非公開 / 已下市 / 年報策展主體 -> 'PRIVATE_NO_QUOTE' (嚴禁捏造任何市場倍數)
    - 上市獨立合併主體 (CONSOLIDATED) -> 'STANDALONE_EQUITY'
    - 上市集團事業部 / 內部部門 (BUSINESS_UNIT / INTERNAL_DIVISION) -> 'PARENT_EQUITY'
    """
    norm_ticker = (ticker or "").strip().upper()
    if (
        data_source == "annual_report_curated"
        or norm_ticker == "PRIVATE"
        or (node_id is not None and node_id in CURATED_ANNUAL_REPORT_DATA)
    ):
        return "PRIVATE_NO_QUOTE"
    if entity_scope == "CONSOLIDATED":
        return "STANDALONE_EQUITY"
    return "PARENT_EQUITY"


def compute_price_52w_position_pct(
    price: Optional[float],
    low: Optional[float],
    high: Optional[float],
) -> Optional[float]:
    p = _safe_float(price)
    lo = _safe_float(low)
    hi = _safe_float(high)
    if p is None or lo is None or hi is None:
        return None
    if p <= 0.0 or lo <= 0.0 or hi <= 0.0 or hi <= lo:
        return None
    raw_pct = ((p - lo) / (hi - lo)) * 100.0
    clipped = min(max(raw_pct, 0.0), 100.0)
    return round(clipped, 2)


def compute_cyclical_peak_trap(
    valuation_scope: str,
    operating_margin_pct: Optional[float],
    through_the_cycle_om_pct: Optional[float],
    forward_pe: Optional[float],
    trailing_pe: Optional[float],
) -> bool:
    """
    景氣高點低 P/E 陷阱偵測 (Cyclical Peak Trap Guardrail)：
    僅針對公開上市股權 (valuation_scope != 'PRIVATE_NO_QUOTE')，採用合併營益率與合併跨景氣均值對照
    (因股票倍數定價的是合併股權)；當 (OM - TTC_OM) >= 12.0 pp 且有效正本益比 < 15.0x 時觸發警示。
    """
    if valuation_scope == "PRIVATE_NO_QUOTE":
        return False
    om = _safe_float(operating_margin_pct)
    ttc_om = _safe_float(through_the_cycle_om_pct)
    if om is None or ttc_om is None:
        return False
    if (om - ttc_om) < 12.0:
        return False
    fpe = _safe_float(forward_pe)
    tpe = _safe_float(trailing_pe)
    eff_pe: Optional[float] = None
    if fpe is not None and fpe > 0.0:
        eff_pe = fpe
    elif tpe is not None and tpe > 0.0:
        eff_pe = tpe
    if eff_pe is None:
        return False
    return eff_pe < 15.0


def empty_private_valuation_fields() -> Dict[str, Any]:
    """非公開/下市主體標準空白估值字典 (全數為 None，絕不捏造報價或倍數)"""
    return {
        "share_price_local": None,
        "price_currency": None,
        "week_52_high": None,
        "week_52_low": None,
        "price_52w_position_pct": None,
        "trailing_pe": None,
        "forward_pe": None,
        "ev_to_ebitda": None,
        "ev_to_sales": None,
        "beta": None,
        "valuation_scope": "PRIVATE_NO_QUOTE",
        "cyclical_peak_trap": False,
    }


def _parse_split_ratio(raw_factor: Any) -> Optional[float]:
    """解析 Yahoo Finance lastSplitFactor (如 '5:1' -> 5.0, '3:2' -> 1.5)。"""
    if not raw_factor or not isinstance(raw_factor, str) or ":" not in raw_factor:
        return None
    parts = raw_factor.split(":", 1)
    num = _safe_float(parts[0].strip())
    den = _safe_float(parts[1].strip())
    if num is None or den is None or num <= 0.0 or den <= 0.0:
        return None
    return num / den


def _detect_recent_split_corrupted_forward_pe(
    info: Dict[str, Any],
    forward_pe: Optional[float],
    trailing_pe: Optional[float],
    ev_to_ebitda: Optional[float],
    reference_ts: Optional[float] = None,
) -> Optional[str]:
    """
    偵測 Yahoo Finance 於近一年發生大額拆股 (>=2:1) 後，將拆股後股價誤除以拆股前 forwardEps
    產生之虛低 forwardPE (如東京威力科創 8035.T 5:1 拆股後誤報 6.01x)。
    若確認為拆股口徑錯配，回傳診斷字串供呼叫端將 forward_pe 誠實置空 (None)，絕不捏造估算值。
    """
    if forward_pe is None or forward_pe <= 0.0:
        return None
    factor = _parse_split_ratio(info.get("lastSplitFactor"))
    split_ts = _safe_float(info.get("lastSplitDate"))
    if factor is None or factor < 2.0 or split_ts is None:
        return None
    now_ts = time.time() if reference_ts is None else float(reference_ts)
    age_days = (now_ts - split_ts) / 86400.0
    if age_days < -7.0 or age_days > 365.0:
        return None

    mcap = _safe_float(info.get("marketCap"))
    net_inc = _safe_float(info.get("netIncomeToCommon"))
    implied_tpe = (mcap / net_inc) if (mcap is not None and mcap > 0.0 and net_inc is not None and net_inc > 0.0) else None
    pe_anchor = implied_tpe if (implied_tpe is not None and implied_tpe > 0.0) else trailing_pe
    if pe_anchor is None or pe_anchor <= 0.0:
        return None

    # 拆股後價格 / 拆股前 forwardEps 會使 pe_anchor / forward_pe 接近拆股倍數，且 forward_pe 顯著低於 EV/EBITDA
    if (pe_anchor / forward_pe) >= 0.70 * factor and (
        ev_to_ebitda is None or ev_to_ebitda <= 0.0 or forward_pe < 0.55 * ev_to_ebitda
    ):
        return f"forward_pe withheld (Yahoo split-unadjusted EPS after {info.get('lastSplitFactor')} split)"
    return None


def extract_live_valuation_fields(
    info: Dict[str, Any],
    reference_ts: Optional[float] = None,
) -> Dict[str, Any]:
    """
    從 yfinance tk.info 擷取真實公開市場股價、52 週區間與估值倍數。
    - 妥善處理倫敦證交所便士報價 (GBp / GBX -> GBP / 100)，並校正 Yahoo 常見 100x P/E 單位錯配。
    - 偵測近期拆股 (>=2:1) 導致之 Yahoo 拆股前 forwardEps 錯配，將受汙染之 forward_pe 誠實置空 (None)。
    - 所有缺漏或非有限數值皆保留為 None；負值倍數保留真實有限浮點值，由前端離群區明確標示。
    """
    raw_ccy = str(info.get("currency") or "").strip()
    is_pence = raw_ccy in ("GBp", "GBX")
    price_currency: Optional[str] = "GBP" if is_pence else (raw_ccy.upper() if raw_ccy else None)
    scale = 0.01 if is_pence else 1.0

    raw_price = _safe_float(info.get("currentPrice"))
    if raw_price is None or raw_price <= 0.0:
        raw_price = _safe_float(info.get("regularMarketPrice"))
    if raw_price is None or raw_price <= 0.0:
        raw_price = _safe_float(info.get("previousClose"))

    share_price_local = (
        round(raw_price * scale, 4)
        if (raw_price is not None and raw_price > 0.0 and raw_price * scale < 1e8)
        else None
    )

    raw_high = _safe_float(info.get("fiftyTwoWeekHigh"))
    week_52_high = (
        round(raw_high * scale, 4)
        if (raw_high is not None and raw_high > 0.0 and raw_high * scale < 1e8)
        else None
    )

    raw_low = _safe_float(info.get("fiftyTwoWeekLow"))
    week_52_low = (
        round(raw_low * scale, 4)
        if (raw_low is not None and raw_low > 0.0 and raw_low * scale < 1e8)
        else None
    )

    price_52w_position_pct = compute_price_52w_position_pct(
        share_price_local, week_52_low, week_52_high
    )

    trailing_pe = _bounded_float(info.get("trailingPE"), max_abs=1e6, decimals=2)
    forward_pe = _bounded_float(info.get("forwardPE"), max_abs=1e6, decimals=2)

    # 校正 Yahoo Finance 對 GBp 報價股將便士價除以英鎊 EPS 產生之 100x P/E 誤差
    if is_pence and share_price_local is not None and share_price_local > 0.0:
        t_eps = _safe_float(info.get("trailingEps"))
        if trailing_pe is not None and trailing_pe > 0.0 and t_eps is not None and t_eps > 0.0:
            expected_tpe = share_price_local / t_eps
            if expected_tpe > 0.0 and 50.0 <= (trailing_pe / expected_tpe) <= 150.0:
                trailing_pe = round(trailing_pe / 100.0, 2)
        f_eps = _safe_float(info.get("forwardEps"))
        if forward_pe is not None and forward_pe > 0.0 and f_eps is not None and f_eps > 0.0:
            expected_fpe = share_price_local / f_eps
            if expected_fpe > 0.0 and 50.0 <= (forward_pe / expected_fpe) <= 150.0:
                forward_pe = round(forward_pe / 100.0, 2)

    ev_to_ebitda = _bounded_float(info.get("enterpriseToEbitda"), max_abs=1e6, decimals=2)
    ev_to_sales = _bounded_float(info.get("enterpriseToRevenue"), max_abs=1e6, decimals=2)
    beta = _bounded_float(info.get("beta"), max_abs=99.0, decimals=3)

    if _detect_recent_split_corrupted_forward_pe(
        info=info,
        forward_pe=forward_pe,
        trailing_pe=trailing_pe,
        ev_to_ebitda=ev_to_ebitda,
        reference_ts=reference_ts,
    ):
        forward_pe = None

    return {
        "share_price_local": share_price_local,
        "price_currency": price_currency,
        "week_52_high": week_52_high,
        "week_52_low": week_52_low,
        "price_52w_position_pct": price_52w_position_pct,
        "trailing_pe": trailing_pe,
        "forward_pe": forward_pe,
        "ev_to_ebitda": ev_to_ebitda,
        "ev_to_sales": ev_to_sales,
        "beta": beta,
    }


def fetch_fx_rates_per_usd() -> Dict[str, float]:
    """從 Yahoo Finance 抓取即時匯率，統一換算為『每 1 美元對應多少該幣別』"""
    rates = dict(FALLBACK_FX_PER_USD)
    direct_quote = {  # Yahoo quote = units of currency per 1 USD
        "TWD": "TWD=X",
        "JPY": "JPY=X",
        "KRW": "KRW=X",
        "HKD": "HKD=X",
        "CNY": "CNY=X",
    }
    inverse_quote = {  # Yahoo quote = USD per 1 unit of currency
        "EUR": "EURUSD=X",
        "GBP": "GBPUSD=X",
    }
    for ccy, sym in direct_quote.items():
        try:
            info = yf.Ticker(sym).info or {}
            px = _safe_float(info.get("regularMarketPrice") or info.get("previousClose"))
            if px and px > 0:
                rates[ccy] = round(px, 6)
        except Exception:
            pass
    for ccy, sym in inverse_quote.items():
        try:
            info = yf.Ticker(sym).info or {}
            px = _safe_float(info.get("regularMarketPrice") or info.get("previousClose"))
            if px and px > 0:
                rates[ccy] = round(1.0 / px, 6)
        except Exception:
            pass
    return rates


def to_usd(amount: Optional[float], currency: Optional[str], fx_per_usd: Dict[str, float]) -> Optional[float]:
    if amount is None:
        return None
    ccy = (currency or "USD").strip()
    if ccy in ("GBp", "GBX"):  # London Stock Exchange pence
        amount = amount / 100.0
        ccy = "GBP"
    rate = fx_per_usd.get(ccy.upper())
    if not rate or rate <= 0:
        return None
    return amount / rate


def infer_exchange(ticker: str, info: Dict[str, Any]) -> str:
    if ticker == "PRIVATE":
        return "PRIVATE"
    exch = info.get("exchange") or info.get("fullExchangeName")
    if ticker.endswith(".TW"):
        return "TWSE"
    if ticker.endswith(".TWO"):
        return "TPEx"
    if ticker.endswith(".T"):
        return "TSE"
    if ticker.endswith(".KS"):
        return "KRX"
    if ticker.endswith(".AS"):
        return "Euronext AMS"
    if ticker.endswith(".DE"):
        return "XETRA"
    if ticker.endswith(".PA"):
        return "Euronext PAR"
    if ticker.endswith(".HK"):
        return "HKEX"
    if ticker.endswith(".SS"):
        return "SSE"
    if ticker.endswith(".SZ"):
        return "SZSE"
    if ticker.endswith(".L"):
        return "LSE"
    if exch in ("NMS", "NGM", "NCM", "NASDAQ"):
        return "NASDAQ"
    if exch in ("NYQ", "NYSE"):
        return "NYSE"
    return str(exch or "US")


def _parse_col_date(col: Any) -> Optional[datetime]:
    if hasattr(col, "to_pydatetime"):
        try:
            dt = col.to_pydatetime()
            return dt.replace(tzinfo=None)
        except Exception:
            pass
    s = str(col)[:10]
    try:
        return datetime.strptime(s, "%Y-%m-%d")
    except ValueError:
        return None


def _extract_statement_pair(
    df_primary: Any,
    keys_a: List[str],
    df_secondary: Any,
    keys_b: List[str],
) -> Tuple[Optional[float], Optional[float], Optional[str]]:
    """
    在兩張 (或同一張) 財報 DataFrame 中，找最新一個同時具備 keys_a 與 keys_b 非空值的同年度欄位，
    確保計算比率 (如 R&D / Revenue、Inventory / COGS、CapEx / Revenue) 時分子分母口徑與財年嚴格對齊。
    """
    if df_primary is None or df_primary.empty or df_secondary is None or df_secondary.empty:
        return None, None, None

    common_cols = [c for c in df_primary.columns if c in df_secondary.columns]
    cols_to_check = common_cols + [c for c in df_primary.columns if c not in common_cols]

    for col in cols_to_check:
        val_a = None
        for ka in keys_a:
            if ka in df_primary.index:
                val_a = _safe_float(df_primary.loc[ka, col])
                if val_a is not None:
                    break
        if val_a is None:
            continue

        # 僅允許完全相同欄位或 45 天以內之 52/53 週相近財年期末對齊，杜絕跨年度錯配
        if col in df_secondary.columns:
            sec_cols = [col]
        else:
            dt_a = _parse_col_date(col)
            sec_cols = []
            if dt_a is not None:
                for scol in df_secondary.columns:
                    dt_b = _parse_col_date(scol)
                    if dt_b is not None and abs((dt_a - dt_b).days) <= 45:
                        sec_cols.append(scol)

        val_b = None
        for scol in sec_cols:
            for kb in keys_b:
                if kb in df_secondary.index:
                    val_b = _safe_float(df_secondary.loc[kb, scol])
                    if val_b is not None:
                        break
            if val_b is not None:
                break

        if val_b is not None:
            return val_a, val_b, str(col)[:10]

    return None, None, None


def _extract_first_non_nan(df: Any, keys: List[str]) -> Tuple[Optional[float], Optional[str]]:
    if df is None or df.empty:
        return None, None
    for col in df.columns:
        for k in keys:
            if k in df.index:
                val = _safe_float(df.loc[k, col])
                if val is not None:
                    return val, str(col)[:10]
    return None, None


def _extract_value_at_col(df: Any, col: Any, keys: List[str]) -> Optional[float]:
    if df is None or df.empty or col not in df.columns:
        return None
    for k in keys:
        if k in df.index:
            val = _safe_float(df.loc[k, col])
            if val is not None:
                return val
    return None


def _select_four_consecutive_quarters(
    df: Any,
    required_keys: Optional[List[str]] = None,
) -> Optional[Tuple[List[Any], datetime]]:
    """
    從 quarterly DataFrame 嚴格篩選最新 4 個連續季度欄位：
    - 若指定 required_keys (如營收欄位)，自動跳過尚未公布數值之 NaN 佔位季度 (如 TER 最新未補齊欄位)
    - 驗證首尾日期跨距落在 240~335 天 (約 9 個月間隔 = 4 個真實季度)，
      杜絕將半年度 (6M) 報表誤加總成 24 個月營收。
    """
    if df is None or df.empty or len(df.columns) < 4:
        return None
    dated: List[Tuple[datetime, Any]] = []
    for c in df.columns:
        dt = _parse_col_date(c)
        if dt is None:
            continue
        if required_keys is not None:
            v = _extract_value_at_col(df, c, required_keys)
            if v is None or v == 0:
                continue
        dated.append((dt, c))
    dated.sort(key=lambda x: x[0], reverse=True)
    if len(dated) < 4:
        return None
    for start in range(len(dated) - 3):
        window = dated[start : start + 4]
        span_days = (window[0][0] - window[3][0]).days
        if 240 <= span_days <= 335:
            # 確保相鄰兩期之間距皆為單季 (~55~125 天)
            gaps_ok = all(55 <= (window[i][0] - window[i + 1][0]).days <= 125 for i in range(3))
            if gaps_ok:
                return [w[1] for w in window], window[0][0]
    return None


def _select_clean_operating_income_4q(qfin: Any, q_cols: List[Any]) -> Optional[float]:
    """
    擷取 4Q 營業利益並防範 Yahoo 對日本 J-GAAP / IFRS 企業漏扣管銷費用 (SG&A) 之失真：
    若合成 'Operating Income' 顯著高於 'Pretax Income' (>1.25x 且 Pretax>0)，
    自動改採 'Total Operating Income As Reported' (如 DISCO) 或 'EBIT' (如 Hoya)。
    """
    op_reported = _sum_4q_metric(qfin, q_cols, ["Total Operating Income As Reported"])
    op_std = _sum_4q_metric(qfin, q_cols, ["Operating Income"])
    ebit = _sum_4q_metric(qfin, q_cols, ["EBIT"])
    pretax = _sum_4q_metric(qfin, q_cols, ["Pretax Income"])

    # 若合成 Operating Income 顯著偏離 Pretax Income (如 DISCO 355B vs 219B、Hoya 504B vs 366B)，優先採官方申報值
    if op_std is not None and pretax is not None and pretax > 0 and op_std > 1.25 * pretax:
        if op_reported is not None and op_reported <= 1.25 * pretax:
            return op_reported
        if ebit is not None and ebit <= 1.25 * pretax:
            return ebit
    if op_std is not None:
        return op_std
    if op_reported is not None:
        return op_reported
    return ebit


def _select_clean_operating_income_col(fin: Any, col: Any) -> Optional[float]:
    op_reported = _extract_value_at_col(fin, col, ["Total Operating Income As Reported"])
    op_std = _extract_value_at_col(fin, col, ["Operating Income"])
    ebit = _extract_value_at_col(fin, col, ["EBIT"])
    pretax = _extract_value_at_col(fin, col, ["Pretax Income"])

    if op_std is not None and pretax is not None and pretax > 0 and op_std > 1.25 * pretax:
        if op_reported is not None and op_reported <= 1.25 * pretax:
            return op_reported
        if ebit is not None and ebit <= 1.25 * pretax:
            return ebit
    if op_std is not None:
        return op_std
    if op_reported is not None:
        return op_reported
    return ebit


def _sum_4q_metric(qdf: Any, cols: List[Any], keys: List[str]) -> Optional[float]:
    """嚴格要求 4 個季度欄位皆具非空數值才加總為 4Q GAAP TTM，絕不以 2Q/3Q 充數。"""
    if qdf is None or qdf.empty or len(cols) != 4:
        return None
    total = 0.0
    for c in cols:
        val = _extract_value_at_col(qdf, c, keys)
        if val is None:
            return None
        total += val
    return total


def _extract_avg_inventory(
    qbs: Any,
    bs: Any,
    ref_end_dt: Optional[datetime],
) -> Tuple[Optional[float], str]:
    """
    計算平均存貨 (Average Inventory) 以消除期末單點庫存波動：
    優先採用 4Q 季報資產負債表 (近 14 個月內各季存貨算術平均)，
    次採年報最新兩年度平均存貨，最後回退至最新單期存貨。
    """
    inv_keys = ["Inventory", "Finished Goods"]
    if qbs is not None and not qbs.empty:
        q_vals: List[float] = []
        dated_q: List[Tuple[datetime, Any]] = []
        for c in qbs.columns:
            dt = _parse_col_date(c)
            if dt is not None:
                dated_q.append((dt, c))
        dated_q.sort(key=lambda x: x[0], reverse=True)
        anchor = ref_end_dt or (dated_q[0][0] if dated_q else None)
        for dt, c in dated_q:
            if anchor is not None and abs((anchor - dt).days) > 410:
                continue
            v = _extract_value_at_col(qbs, c, inv_keys)
            if v is not None and v >= 0.0:
                q_vals.append(v)
            if len(q_vals) >= 5:
                break
        if len(q_vals) >= 2:
            return sum(q_vals) / len(q_vals), "quarterly_avg"
        if len(q_vals) == 1:
            return q_vals[0], "quarterly_point"

    if bs is not None and not bs.empty:
        a_vals: List[float] = []
        dated_a: List[Tuple[datetime, Any]] = []
        for c in bs.columns:
            dt = _parse_col_date(c)
            if dt is not None:
                dated_a.append((dt, c))
        dated_a.sort(key=lambda x: x[0], reverse=True)
        for _, c in dated_a[:2]:
            v = _extract_value_at_col(bs, c, inv_keys)
            if v is not None and v >= 0.0:
                a_vals.append(v)
        if len(a_vals) >= 2:
            return sum(a_vals) / len(a_vals), "annual_2y_avg"
        if len(a_vals) == 1:
            return a_vals[0], "annual_point"

    return None, "missing"


def _match_secondary_col(df_sec: Any, ref_dt: datetime, max_days: int = 45) -> Optional[Any]:
    if df_sec is None or df_sec.empty:
        return None
    best_col = None
    best_diff = max_days + 1
    for c in df_sec.columns:
        dt = _parse_col_date(c)
        if dt is not None:
            diff = abs((ref_dt - dt).days)
            if diff <= max_days and diff < best_diff:
                best_diff = diff
                best_col = c
    return best_col


def _extract_annual_history_panel(
    fin: Any,
    bs: Any,
    cf: Any,
    fin_ccy: str,
    fx_per_usd: Dict[str, float],
    zero_inv: bool,
) -> List[Dict[str, Any]]:
    """擷取 3Y-4Y 年度財報歷史面板 (供跨景氣週期利潤率與 company_financial_history 表寫入)"""
    if fin is None or fin.empty:
        return []

    dated_cols: List[Tuple[datetime, Any]] = []
    for c in fin.columns:
        dt = _parse_col_date(c)
        if dt is not None:
            dated_cols.append((dt, c))
    dated_cols.sort(key=lambda x: x[0], reverse=True)

    rev_keys = ["Total Revenue", "Operating Revenue"]
    gp_keys = ["Gross Profit"]
    cogs_keys = ["Cost Of Revenue", "Reconciled Cost Of Revenue"]
    op_keys = ["Operating Income", "Total Operating Income As Reported", "EBIT"]
    rd_keys = ["Research And Development"]
    capex_keys = ["Capital Expenditure", "Purchase Of PPE"]
    da_keys_cf = ["Depreciation And Amortization", "Depreciation Amortization Depletion"]
    da_keys_fin = ["Reconciled Depreciation", "Depreciation And Amortization In Income Statement"]
    inv_keys = ["Inventory", "Finished Goods"]

    panel: List[Dict[str, Any]] = []
    seen_years: set = set()

    for dt, col in dated_cols[:5]:
        fy = dt.year
        if fy in seen_years:
            continue
        rev = _extract_value_at_col(fin, col, rev_keys)
        if rev is None or rev <= 0:
            continue
        rev_usd = to_usd(rev, fin_ccy, fx_per_usd)
        if rev_usd is None or rev_usd <= 0:
            continue

        gp = _extract_value_at_col(fin, col, gp_keys)
        cogs = _extract_value_at_col(fin, col, cogs_keys)
        eff_cogs = abs(cogs) if cogs is not None else None
        gm_pct: Optional[float] = None
        if gp is not None:
            gm_pct = round((gp / rev) * 100.0, 2)
        elif eff_cogs is not None:
            gm_pct = round(((rev - eff_cogs) / rev) * 100.0, 2)

        # IFRS Nature-of-Expense 防呆 (如 Hoya 7741.T)：若實體製造業年報 Cost Of Revenue 僅計原料 (<20% 營收)
        # 且合成 Operating Income > 1.25x Pretax，改以 Total Expenses 作為全製造成本計算真實歷史毛利率與 DIO
        op_std_c = _extract_value_at_col(fin, col, ["Operating Income"])
        pretax_c = _extract_value_at_col(fin, col, ["Pretax Income"])
        tot_exp_c = _extract_value_at_col(fin, col, ["Total Expenses"])
        if (
            not zero_inv
            and eff_cogs is not None
            and (eff_cogs / rev) < 0.20
            and op_std_c is not None
            and pretax_c is not None
            and pretax_c > 0
            and op_std_c > 1.25 * pretax_c
            and tot_exp_c is not None
            and abs(tot_exp_c) > 2.0 * eff_cogs
            and rev > abs(tot_exp_c)
        ):
            eff_cogs = abs(tot_exp_c)
            gm_pct = round(((rev - eff_cogs) / rev) * 100.0, 2)

        op_inc = _select_clean_operating_income_col(fin, col)
        om_pct = round((op_inc / rev) * 100.0, 2) if op_inc is not None else None

        rd = _extract_value_at_col(fin, col, rd_keys)
        rd_pct = round((abs(rd) / rev) * 100.0, 2) if rd is not None else None

        cf_col = _match_secondary_col(cf, dt)
        capex = _extract_value_at_col(cf, cf_col, capex_keys) if cf_col is not None else None
        capex_pct = round((abs(capex) / rev) * 100.0, 2) if capex is not None else None

        da = _extract_value_at_col(cf, cf_col, da_keys_cf) if cf_col is not None else None
        if da is None:
            da = _extract_value_at_col(fin, col, da_keys_fin)
        da_pct = round((abs(da) / rev) * 100.0, 2) if da is not None else None

        if zero_inv:
            dio_y: Optional[float] = 0.0
        else:
            bs_col = _match_secondary_col(bs, dt)
            inv = _extract_value_at_col(bs, bs_col, inv_keys) if bs_col is not None else None
            if inv is not None and eff_cogs is not None and eff_cogs > 0:
                dio_val = (max(inv, 0.0) / eff_cogs) * 365.0
                dio_y = round(dio_val, 1) if 0.0 <= dio_val <= 450.0 else None
            else:
                dio_y = None

        seen_years.add(fy)
        panel.append(
            {
                "fiscal_year": fy,
                "fiscal_period_end": dt.strftime("%Y-%m-%d"),
                "annual_revenue_usd_bil": round(rev_usd / 1e9, 2),
                "gross_margin_pct": gm_pct,
                "operating_margin_pct": om_pct,
                "rd_intensity_pct": rd_pct,
                "capex_intensity_pct": capex_pct,
                "da_intensity_pct": da_pct,
                "inventory_days": dio_y,
                "data_source": "yfinance_annual",
            }
        )
        if len(panel) >= 4:
            break

    return panel


def _compute_through_the_cycle_margins(
    history: List[Dict[str, Any]],
    fallback_gm: float,
    fallback_om: float,
) -> Tuple[float, float]:
    gms = [float(h["gross_margin_pct"]) for h in history if h.get("gross_margin_pct") is not None]
    oms = [float(h["operating_margin_pct"]) for h in history if h.get("operating_margin_pct") is not None]
    ttc_gm = round(sum(gms) / len(gms), 2) if gms else round(fallback_gm, 2)
    ttc_om = round(sum(oms) / len(oms), 2) if oms else round(fallback_om, 2)
    return ttc_gm, ttc_om


def fetch_ticker_raw(ticker: str, max_retries: int = 3) -> Dict[str, Any]:
    """
    從 yfinance 抓取單一 ticker 之 info + quarterly & annual financials/balance_sheet/cashflow，
    含 .TW -> .TWO 自動備援與指數退避重試。
    """
    candidates = [ticker]
    if ticker.endswith(".TW"):
        candidates.append(ticker[:-3] + ".TWO")

    last_err: Optional[str] = None
    for cand in candidates:
        for attempt in range(max_retries):
            try:
                tk = yf.Ticker(cand)
                info = tk.info or {}
                fin = tk.financials
                bs = tk.balance_sheet
                cf = tk.cashflow
                qfin = tk.quarterly_financials
                qbs = tk.quarterly_balance_sheet
                qcf = tk.quarterly_cashflow
                has_core = (
                    bool(info.get("totalRevenue") or info.get("marketCap"))
                    or (fin is not None and not fin.empty)
                    or (qfin is not None and not qfin.empty)
                )
                if has_core:
                    return {
                        "yf_ticker": cand,
                        "info": info,
                        "financials": fin,
                        "balance_sheet": bs,
                        "cashflow": cf,
                        "quarterly_financials": qfin,
                        "quarterly_balance_sheet": qbs,
                        "quarterly_cashflow": qcf,
                        "ok": True,
                    }
                # 404 / delisted 無資料時不必重複重試相同 ticker
                break
            except Exception as e:
                last_err = str(e)
                wait_s = 1.5 * (attempt + 1)
                time.sleep(wait_s)
    return {"yf_ticker": ticker, "ok": False, "error": last_err or "No live quote or financials returned"}


def build_company_record(
    node: Dict[str, Any],
    raw: Optional[Dict[str, Any]],
    fx_per_usd: Dict[str, float],
    fetched_at_iso: str,
    previous_record: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    node_id = node["node_id"]
    meta = node.get("metadata", {})
    ticker = str(meta.get("ticker") or "PRIVATE")
    country = str(meta.get("country") or "US")
    struct = COMPANY_STRUCTURAL_PROFILES.get(node_id, {})
    curated_full = CURATED_ANNUAL_REPORT_DATA.get(node_id)
    curated_sec = SECONDARY_FIELD_CURATED_FALLBACKS.get(node_id, {})

    entity_scope = struct.get("entity_scope", "CONSOLIDATED")
    segment_revenue_ratio = float(struct.get("segment_revenue_ratio", 1.0))
    seg_gm_override = _safe_float(struct.get("segment_gross_margin_pct"))
    seg_om_override = _safe_float(struct.get("segment_operating_margin_pct"))
    is_idm = bool(struct.get("is_idm", False))

    # 1. 若為非公開/下市或 yfinance 無法抓取，優先使用年報策展基準，其次保留先前已驗證快照
    if curated_full is not None or not raw or not raw.get("ok"):
        if curated_full is None:
            if previous_record is not None:
                prev = dict(previous_record)
                prev["name_zh"] = node["name_zh"]
                prev["name_en"] = node["name_en"]
                prev["headquarters_country"] = country
                prev["entity_scope"] = entity_scope
                prev["segment_revenue_ratio"] = segment_revenue_ratio
                prev["segment_gross_margin_pct"] = seg_gm_override
                prev["segment_operating_margin_pct"] = seg_om_override
                prev["is_idm"] = is_idm
                prev["moat_tier"] = struct.get("moat_tier", prev.get("moat_tier", "NARROW_MOAT"))
                prev["moat_type"] = struct.get("moat_type", prev.get("moat_type", "半導體供應鏈關鍵技術護城河"))
                prev["geopolitical_status"] = struct.get("geopolitical_status", prev.get("geopolitical_status", "CLEAN"))
                prev["geopolitical_note"] = struct.get("geopolitical_note", prev.get("geopolitical_note"))
                prev["capex_cyclicality"] = struct.get("capex_cyclicality", prev.get("capex_cyclicality", "MEDIUM"))
                prev["high_concentration_customer"] = struct.get("high_concentration_customer")
                if prev.get("through_the_cycle_gm_pct") is None:
                    prev["through_the_cycle_gm_pct"] = prev.get("gross_margin_pct")
                if prev.get("through_the_cycle_om_pct") is None:
                    prev["through_the_cycle_om_pct"] = prev.get("operating_margin_pct")
                if prev.get("ttm_basis") is None:
                    prev["ttm_basis"] = "prior_snapshot"
                if prev.get("history") is None:
                    prev["history"] = []
                # 確保回退快照完整具備 Phase 4 估值與景氣防呆欄位
                prev_val_scope = resolve_valuation_scope(
                    str(prev.get("data_source") or "yfinance_live"),
                    prev.get("ticker"),
                    entity_scope,
                    node_id,
                )
                prev["valuation_scope"] = prev_val_scope
                if prev_val_scope == "PRIVATE_NO_QUOTE":
                    prev.update(empty_private_valuation_fields())
                else:
                    for vk in VALUATION_NULLABLE_KEYS:
                        prev.setdefault(vk, None)
                    if prev.get("price_52w_position_pct") is None:
                        prev["price_52w_position_pct"] = compute_price_52w_position_pct(
                            prev.get("share_price_local"),
                            prev.get("week_52_low"),
                            prev.get("week_52_high"),
                        )
                    prev["cyclical_peak_trap"] = compute_cyclical_peak_trap(
                        prev_val_scope,
                        prev.get("operating_margin_pct"),
                        prev.get("through_the_cycle_om_pct"),
                        prev.get("forward_pe"),
                        prev.get("trailing_pe"),
                    )
                err_msg = raw.get("error") if raw else "offline"
                prev_note = str(prev.get("source_note") or "")
                retain_tag = f"Retained verified snapshot from {prev.get('fetched_at', 'prior run')} (live fetch unavailable: {err_msg})"
                if "Retained verified snapshot" not in prev_note:
                    prev["source_note"] = f"{prev_note} | {retain_tag}" if prev_note else retain_tag
                return prev
            raise RuntimeError(
                f"Live yfinance fetch failed for {node_id} ({ticker}) and neither curated annual-report "
                f"nor prior verified snapshot exists: {raw.get('error') if raw else 'unknown error'}"
            )

        curated_hist = CURATED_ANNUAL_HISTORY.get(node_id, [])
        gm_val = round(float(curated_full["gross_margin_pct"]), 2)
        om_val = round(float(curated_full["operating_margin_pct"]), 2)
        ttc_gm, ttc_om = _compute_through_the_cycle_margins(curated_hist, gm_val, om_val)
        da_val = curated_hist[0].get("da_intensity_pct") if curated_hist else None

        notes = [curated_full["source_note"]]
        if struct.get("scope_note"):
            notes.append(struct["scope_note"])
        return {
            "node_id": node_id,
            "ticker": ticker,
            "yf_ticker": ticker,
            "exchange": curated_full["exchange"],
            "name_zh": node["name_zh"],
            "name_en": node["name_en"],
            "headquarters_country": country,
            "entity_scope": entity_scope,
            "segment_revenue_ratio": segment_revenue_ratio,
            "segment_gross_margin_pct": seg_gm_override,
            "segment_operating_margin_pct": seg_om_override,
            "is_idm": is_idm,
            "market_cap_usd_bil": round(float(curated_full["market_cap_usd_bil"]), 2),
            "annual_revenue_usd_bil": round(float(curated_full["annual_revenue_usd_bil"]), 2),
            "gross_margin_pct": gm_val,
            "operating_margin_pct": om_val,
            "through_the_cycle_gm_pct": ttc_gm,
            "through_the_cycle_om_pct": ttc_om,
            "rd_intensity_pct": round(float(curated_full["rd_intensity_pct"]), 2),
            "inventory_days": round(float(curated_full["inventory_days"]), 1),
            "capex_intensity_pct": round(float(curated_full["capex_intensity_pct"]), 2),
            "da_intensity_pct": round(float(da_val), 2) if da_val is not None else None,
            **empty_private_valuation_fields(),
            "moat_tier": struct.get("moat_tier", "NARROW_MOAT"),
            "moat_type": struct.get("moat_type", "產業核心技術與製程壁壘"),
            "geopolitical_status": struct.get("geopolitical_status", "CLEAN"),
            "geopolitical_note": struct.get("geopolitical_note"),
            "capex_cyclicality": struct.get("capex_cyclicality", "MEDIUM"),
            "high_concentration_customer": struct.get("high_concentration_customer"),
            "data_source": "annual_report_curated",
            "ttm_basis": "annual_report_curated",
            "fiscal_period": curated_full["fiscal_period"],
            "fetched_at": fetched_at_iso,
            "source_note": " | ".join(notes),
            "history": curated_hist,
        }

    # 2. 解析 yfinance 即時公開財報 (優先 4Q GAAP TTM，次採對齊年報 GAAP，杜絕 tk.info 口徑錯配)
    info = raw["info"]
    fin = raw.get("financials")
    bs = raw.get("balance_sheet")
    cf = raw.get("cashflow")
    qfin = raw.get("quarterly_financials")
    qbs = raw.get("quarterly_balance_sheet")
    qcf = raw.get("quarterly_cashflow")
    yf_ticker = raw["yf_ticker"]

    trade_ccy = info.get("currency") or "USD"
    fin_ccy = STATEMENT_CURRENCY_OVERRIDES.get(yf_ticker) or info.get("financialCurrency") or trade_ccy
    fallback_fields: List[str] = []

    rev_keys = ["Total Revenue", "Operating Revenue"]
    gp_keys = ["Gross Profit"]
    cogs_keys = ["Cost Of Revenue", "Reconciled Cost Of Revenue"]
    op_keys = ["Operating Income", "Total Operating Income As Reported", "EBIT"]
    rd_keys = ["Research And Development"]
    capex_keys = ["Capital Expenditure", "Purchase Of PPE"]
    da_keys_cf = ["Depreciation And Amortization", "Depreciation Amortization Depletion"]
    da_keys_fin = ["Reconciled Depreciation", "Depreciation And Amortization In Income Statement"]

    # 檢查是否具備嚴格 4 個連續季度損益表 (4Q GAAP TTM；自動略過最新 NaN 佔位季)
    q_sel = _select_four_consecutive_quarters(qfin, required_keys=rev_keys)
    q_cols: Optional[List[Any]] = q_sel[0] if q_sel else None
    q_end_dt: Optional[datetime] = q_sel[1] if q_sel else None
    q_rev_ttm = _sum_4q_metric(qfin, q_cols, rev_keys) if q_cols else None
    has_4q_rev = q_rev_ttm is not None and q_rev_ttm > 0

    qcf_sel = _select_four_consecutive_quarters(qcf, required_keys=capex_keys)
    qcf_cols: Optional[List[Any]] = qcf_sel[0] if qcf_sel else None
    # 確認季現金流與季損益表期末對齊 (差距 <= 45 天)
    qcf_aligned = (
        qcf_cols is not None
        and q_end_dt is not None
        and qcf_sel is not None
        and abs((q_end_dt - qcf_sel[1]).days) <= 45
    )

    # 自動偵測財報幣別與 info.financialCurrency 落差 (防範 HKEX 等以 USD 申報但 Yahoo 標記 CNY/HKD)
    stmt_rev_sample = q_rev_ttm if has_4q_rev else _extract_first_non_nan(fin, rev_keys)[0]
    info_rev_raw = _safe_float(info.get("totalRevenue"))
    if (
        yf_ticker not in STATEMENT_CURRENCY_OVERRIDES
        and fin_ccy != "USD"
        and stmt_rev_sample
        and stmt_rev_sample > 0
        and info_rev_raw
        and info_rev_raw > 0
    ):
        fx_rate = fx_per_usd.get(fin_ccy.upper(), 1.0)
        ratio = info_rev_raw / stmt_rev_sample
        if fx_rate > 2.0 and 0.75 * fx_rate <= ratio <= 1.35 * fx_rate:
            fin_ccy = "USD"

    # 擷取 3Y-4Y 年度歷史面板；若 Yahoo 雲端端點偶發回傳空白或殘缺年報 (如 BESI.AS / 688825.SS)，
    # 保留並合併先前已驗證之多年期歷史面板，絕不覆寫歸零
    history_panel = _extract_annual_history_panel(
        fin=fin,
        bs=bs,
        cf=cf,
        fin_ccy=fin_ccy,
        fx_per_usd=fx_per_usd,
        zero_inv=(node_id in ZERO_INVENTORY_NODES),
    )
    prev_history = (
        previous_record.get("history")
        if (previous_record and isinstance(previous_record.get("history"), list))
        else []
    )
    if prev_history and len(history_panel) < len(prev_history):
        merged_by_fy: Dict[int, Dict[str, Any]] = {}
        for row in prev_history:
            fy = row.get("fiscal_year")
            if fy is not None:
                merged_by_fy[int(fy)] = dict(row)
        for row in history_panel:
            fy = row.get("fiscal_year")
            if fy is not None:
                merged_by_fy[int(fy)] = dict(row)
        history_panel = [merged_by_fy[y] for y in sorted(merged_by_fy.keys(), reverse=True)[:4]]
        fallback_fields.append("history(prior_snapshot)")

    # Market Cap (USD Billions)
    raw_mcap = _safe_float(info.get("marketCap"))
    mcap_usd = to_usd(raw_mcap, trade_ccy, fx_per_usd)
    if mcap_usd is not None:
        mcap_usd_bil = round(mcap_usd / 1e9, 2)
    elif previous_record and previous_record.get("market_cap_usd_bil") is not None:
        mcap_usd_bil = round(float(previous_record["market_cap_usd_bil"]), 2)
        fallback_fields.append("market_cap_usd_bil(prior_snapshot)")
    else:
        mcap_usd_bil = 0.0
        fallback_fields.append("market_cap_usd_bil(unavailable)")

    # Revenue (USD Billions): 優先 4Q GAAP TTM -> 次採最新年報 GAAP -> 若季報與年報皆暫缺但先前記錄具已驗證 GAAP 財報則保留 GAAP 基本面 (仍更新即時股價/估值)，最後才採 info.totalRevenue
    fin_rev, fin_date = _extract_first_non_nan(fin, rev_keys)
    ttm_basis = "quarterly_4q_gaap"
    ref_rev_local: Optional[float] = None
    ref_cogs_local: Optional[float] = None
    retained_prior_gaap_fundamentals = False

    if has_4q_rev and q_end_dt is not None:
        rev_usd = to_usd(q_rev_ttm, fin_ccy, fx_per_usd)
        ref_rev_local = q_rev_ttm
        fiscal_period = f"4Q TTM ({q_end_dt.strftime('%Y-%m')})"
        ttm_basis = "quarterly_4q_gaap"
    elif fin_rev is not None and fin_rev > 0:
        rev_usd = to_usd(fin_rev, fin_ccy, fx_per_usd)
        ref_rev_local = fin_rev
        fiscal_period = f"FY{fin_date[:4]}" if fin_date else "FY_LATEST"
        ttm_basis = "annual_gaap"
    elif (
        previous_record
        and previous_record.get("ttm_basis") in ("quarterly_4q_gaap", "annual_gaap")
        and previous_record.get("annual_revenue_usd_bil") is not None
        and previous_record.get("gross_margin_pct") is not None
        and previous_record.get("operating_margin_pct") is not None
    ):
        rev_usd = float(previous_record["annual_revenue_usd_bil"]) * 1e9
        fiscal_period = str(previous_record.get("fiscal_period") or "PRIOR_GAAP")
        ttm_basis = str(previous_record["ttm_basis"])
        retained_prior_gaap_fundamentals = True
        fallback_fields.append("statements_gaap(prior_snapshot)")
    else:
        raw_rev_ttm = _safe_float(info.get("totalRevenue"))
        rev_usd = to_usd(raw_rev_ttm, fin_ccy, fx_per_usd)
        ref_rev_local = raw_rev_ttm
        fiscal_period = "TTM (info)"
        ttm_basis = "info_fallback"
        fallback_fields.append("revenue(tk_info)")

    if rev_usd is not None and rev_usd > 0:
        annual_revenue_usd_bil = round(rev_usd / 1e9, 2)
    elif previous_record and previous_record.get("annual_revenue_usd_bil") is not None:
        annual_revenue_usd_bil = round(float(previous_record["annual_revenue_usd_bil"]), 2)
        fallback_fields.append("annual_revenue_usd_bil(prior_snapshot)")
    else:
        raise RuntimeError(f"Unable to compute USD revenue for {node_id} ({yf_ticker})")

    # Gross Margin (%) — 優先直接由 4Q GAAP TTM 損益表計算，徹底根治 tk.info 統計口徑分歧；
    # 同步防範 IFRS 性質別費用法 (Nature of Expense, 如 Hoya 7741.T) 僅將原料計入 Cost Of Revenue 之毛利與 DIO 失真
    gross_margin_pct: Optional[float] = None
    gm_info = _safe_float(info.get("grossMargins"))
    if has_4q_rev and q_cols is not None and q_rev_ttm is not None:
        q_gp = _sum_4q_metric(qfin, q_cols, gp_keys)
        q_cogs = _sum_4q_metric(qfin, q_cols, cogs_keys)
        if q_cogs is not None and abs(q_cogs) > 0:
            ref_cogs_local = abs(q_cogs)
        if q_gp is not None:
            gross_margin_pct = round((q_gp / q_rev_ttm) * 100.0, 2)
        elif q_cogs is not None:
            gross_margin_pct = round(((q_rev_ttm - abs(q_cogs)) / q_rev_ttm) * 100.0, 2)

        # IFRS Nature-of-Expense 防呆：實體製造業若 Yahoo 僅抓到原料 (<20% 營收) 導致毛利較 full-COGS info 虛高 >20pp，校正為全成本口徑
        if (
            gross_margin_pct is not None
            and gm_info is not None
            and node_id not in ZERO_INVENTORY_NODES
            and ref_cogs_local is not None
            and (ref_cogs_local / q_rev_ttm) < 0.20
            and (gross_margin_pct - gm_info * 100.0) > 20.0
        ):
            gross_margin_pct = round(gm_info * 100.0, 2)
            ref_cogs_local = q_rev_ttm * max(1.0 - gm_info, 0.05)
            fallback_fields.append("gross_margin_pct(ifrs_full_cogs_adjusted)")

    if gross_margin_pct is None:
        gp, rev_p, _ = _extract_statement_pair(fin, gp_keys, fin, rev_keys)
        if gp is not None and rev_p and rev_p > 0:
            gross_margin_pct = round((gp / rev_p) * 100.0, 2)
            if ttm_basis == "quarterly_4q_gaap":
                fallback_fields.append("gross_margin_pct(annual_gaap)")
        else:
            cogs_p, rev_p2, _ = _extract_statement_pair(fin, cogs_keys, fin, rev_keys)
            if cogs_p is not None and rev_p2 and rev_p2 > 0:
                gross_margin_pct = round(((rev_p2 - abs(cogs_p)) / rev_p2) * 100.0, 2)
                if ttm_basis == "quarterly_4q_gaap":
                    fallback_fields.append("gross_margin_pct(annual_gaap)")

    if gross_margin_pct is None:
        if retained_prior_gaap_fundamentals and previous_record and previous_record.get("gross_margin_pct") is not None:
            gross_margin_pct = round(float(previous_record["gross_margin_pct"]), 2)
            fallback_fields.append("gross_margin_pct(prior_snapshot)")
        elif gm_info is not None:
            gross_margin_pct = round(gm_info * 100.0, 2)
            fallback_fields.append("gross_margin_pct(tk_info)")
        elif previous_record and previous_record.get("gross_margin_pct") is not None:
            gross_margin_pct = round(float(previous_record["gross_margin_pct"]), 2)
            fallback_fields.append("gross_margin_pct(prior_snapshot)")
        else:
            raise RuntimeError(f"Missing verifiable gross margin for {node_id} ({yf_ticker})")

    # Operating Margin (%) — 優先 4Q GAAP TTM 損益表計算 (含日股/IFRS 漏扣管銷防護，同時修正 SNPS / 688825.SS tk.info 偏差)
    operating_margin_pct: Optional[float] = None
    if has_4q_rev and q_cols is not None and q_rev_ttm is not None:
        q_op = _select_clean_operating_income_4q(qfin, q_cols)
        if q_op is not None:
            operating_margin_pct = round((q_op / q_rev_ttm) * 100.0, 2)

    if operating_margin_pct is None:
        if fin is not None and not fin.empty:
            for col in fin.columns:
                op_c = _select_clean_operating_income_col(fin, col)
                rev_c = _extract_value_at_col(fin, col, rev_keys)
                if op_c is not None and rev_c is not None and rev_c > 0:
                    operating_margin_pct = round((op_c / rev_c) * 100.0, 2)
                    if ttm_basis == "quarterly_4q_gaap":
                        fallback_fields.append("operating_margin_pct(annual_gaap)")
                    break

    if operating_margin_pct is None:
        om_info = _safe_float(info.get("operatingMargins"))
        if retained_prior_gaap_fundamentals and previous_record and previous_record.get("operating_margin_pct") is not None:
            operating_margin_pct = round(float(previous_record["operating_margin_pct"]), 2)
            fallback_fields.append("operating_margin_pct(prior_snapshot)")
        elif om_info is not None:
            operating_margin_pct = round(om_info * 100.0, 2)
            fallback_fields.append("operating_margin_pct(tk_info)")
        elif previous_record and previous_record.get("operating_margin_pct") is not None:
            operating_margin_pct = round(float(previous_record["operating_margin_pct"]), 2)
            fallback_fields.append("operating_margin_pct(prior_snapshot)")
        else:
            raise RuntimeError(f"Missing verifiable operating margin for {node_id} ({yf_ticker})")

    # R&D Intensity (%) = 4Q TTM R&D / 4Q TTM Revenue -> Annual GAAP -> Curated Fallback (嚴禁捏造預設值)
    rd_intensity_pct: Optional[float] = None
    if has_4q_rev and q_cols is not None and q_rev_ttm is not None:
        q_rd = _sum_4q_metric(qfin, q_cols, rd_keys)
        if q_rd is not None:
            rd_intensity_pct = round((abs(q_rd) / q_rev_ttm) * 100.0, 2)

    if rd_intensity_pct is None:
        rd_val, rev_for_rd, _ = _extract_statement_pair(fin, rd_keys, fin, rev_keys)
        if rd_val is not None and rev_for_rd and rev_for_rd > 0:
            rd_intensity_pct = round((abs(rd_val) / rev_for_rd) * 100.0, 2)
            if ttm_basis == "quarterly_4q_gaap":
                fallback_fields.append("rd_intensity_pct(annual_gaap)")
        elif "rd_intensity_pct" in curated_sec:
            rd_intensity_pct = round(float(curated_sec["rd_intensity_pct"]), 2)
            fallback_fields.append("rd_intensity_pct(annual_report_curated)")
        elif previous_record and previous_record.get("rd_intensity_pct") is not None:
            rd_intensity_pct = round(float(previous_record["rd_intensity_pct"]), 2)
            fallback_fields.append("rd_intensity_pct(prior_snapshot)")
        else:
            raise ValueError(
                f"Missing verifiable rd_intensity_pct for {node_id} ({yf_ticker}); "
                "add curated annual-report value to SECONDARY_FIELD_CURATED_FALLBACKS."
            )

    # Inventory Days (Average-Inventory DIO = avg_inv / TTM_COGS * 365; 嚴禁捏造預設值)
    if node_id in ZERO_INVENTORY_NODES:
        inventory_days = 0.0
    else:
        dio_resolved: Optional[float] = None
        avg_inv, inv_basis = _extract_avg_inventory(qbs, bs, q_end_dt)

        if avg_inv is not None and ref_cogs_local is not None and ref_cogs_local > 0 and inv_basis.startswith("quarterly"):
            dio_calc = (max(avg_inv, 0.0) / ref_cogs_local) * 365.0
            if 1.0 <= dio_calc <= 450.0:
                dio_resolved = round(dio_calc, 1)

        if dio_resolved is None:
            # 對齊最新年報 (優先 2Y 平均存貨 / 年報 COGS)
            inv_ann, cogs_ann, _ = _extract_statement_pair(bs, ["Inventory", "Finished Goods"], fin, cogs_keys)
            use_inv = avg_inv if (avg_inv is not None and inv_basis == "annual_2y_avg") else inv_ann
            if use_inv is not None and cogs_ann is not None and abs(cogs_ann) > 0:
                dio_calc = (max(use_inv, 0.0) / abs(cogs_ann)) * 365.0
                if 1.0 <= dio_calc <= 450.0:
                    dio_resolved = round(dio_calc, 1)
                    if ttm_basis == "quarterly_4q_gaap":
                        fallback_fields.append("inventory_days(annual_gaap)")
                elif "inventory_days" in curated_sec:
                    dio_resolved = round(float(curated_sec["inventory_days"]), 1)
                    fallback_fields.append("inventory_days(annual_report_curated)")
                else:
                    dio_resolved = round(max(0.0, min(dio_calc, 365.0)), 1)

        if dio_resolved is not None:
            inventory_days = dio_resolved
        elif "inventory_days" in curated_sec:
            inventory_days = round(float(curated_sec["inventory_days"]), 1)
            fallback_fields.append("inventory_days(annual_report_curated)")
        elif previous_record and previous_record.get("inventory_days") is not None:
            inventory_days = round(float(previous_record["inventory_days"]), 1)
            fallback_fields.append("inventory_days(prior_snapshot)")
        else:
            raise ValueError(
                f"Missing verifiable inventory_days for {node_id} ({yf_ticker}); "
                "add curated annual-report value to SECONDARY_FIELD_CURATED_FALLBACKS."
            )

    # CapEx Intensity (%) = 4Q TTM |CapEx| / 4Q TTM Revenue -> Annual GAAP -> Curated Fallback
    capex_intensity_pct: Optional[float] = None
    if has_4q_rev and qcf_aligned and qcf_cols is not None and q_rev_ttm is not None:
        q_capex = _sum_4q_metric(qcf, qcf_cols, capex_keys)
        if q_capex is not None:
            capex_intensity_pct = round((abs(q_capex) / q_rev_ttm) * 100.0, 2)

    if capex_intensity_pct is None:
        capex_val, rev_for_capex, _ = _extract_statement_pair(cf, capex_keys, fin, rev_keys)
        if capex_val is not None and rev_for_capex and rev_for_capex > 0:
            capex_intensity_pct = round((abs(capex_val) / rev_for_capex) * 100.0, 2)
            if ttm_basis == "quarterly_4q_gaap":
                fallback_fields.append("capex_intensity_pct(annual_gaap)")
        elif "capex_intensity_pct" in curated_sec:
            capex_intensity_pct = round(float(curated_sec["capex_intensity_pct"]), 2)
            fallback_fields.append("capex_intensity_pct(annual_report_curated)")
        elif previous_record and previous_record.get("capex_intensity_pct") is not None:
            capex_intensity_pct = round(float(previous_record["capex_intensity_pct"]), 2)
            fallback_fields.append("capex_intensity_pct(prior_snapshot)")
        else:
            raise ValueError(
                f"Missing verifiable capex_intensity_pct for {node_id} ({yf_ticker}); "
                "add curated annual-report value to SECONDARY_FIELD_CURATED_FALLBACKS."
            )

    # D&A Intensity (%) = |D&A| / Revenue (4Q TTM -> Annual GAAP -> Curated Fallback; nullable if absent)
    # 同步防範日股/J-GAAP 缺乏季度現金流量表時，qfin 僅列管銷無形攤銷導致 D&A 嚴重低估 (如 DISCO 0.2% vs 年報 3.39%)
    da_intensity_pct: Optional[float] = None
    da_from_qfin_only = False
    if has_4q_rev and q_rev_ttm is not None:
        q_da = _sum_4q_metric(qcf, qcf_cols, da_keys_cf) if (qcf_aligned and qcf_cols is not None) else None
        if q_da is None and q_cols is not None:
            q_da = _sum_4q_metric(qfin, q_cols, da_keys_fin)
            if q_da is not None:
                da_from_qfin_only = True
        if q_da is not None:
            da_intensity_pct = round((abs(q_da) / q_rev_ttm) * 100.0, 2)

    ann_da_val, ann_rev_for_da, _ = _extract_statement_pair(cf, da_keys_cf, fin, rev_keys)
    if ann_da_val is None:
        ann_da_val, ann_rev_for_da, _ = _extract_statement_pair(fin, da_keys_fin, fin, rev_keys)
    ann_da_pct = (
        round((abs(ann_da_val) / ann_rev_for_da) * 100.0, 2)
        if (ann_da_val is not None and ann_rev_for_da and ann_rev_for_da > 0)
        else None
    )

    if da_from_qfin_only and ann_da_pct is not None and ann_da_pct > 1.5 and (da_intensity_pct or 0.0) < 0.35 * ann_da_pct:
        da_intensity_pct = ann_da_pct
        if ttm_basis == "quarterly_4q_gaap":
            fallback_fields.append("da_intensity_pct(annual_gaap)")
    elif da_intensity_pct is None:
        if ann_da_pct is not None:
            da_intensity_pct = ann_da_pct
            if ttm_basis == "quarterly_4q_gaap":
                fallback_fields.append("da_intensity_pct(annual_gaap)")
        elif "da_intensity_pct" in curated_sec:
            da_intensity_pct = round(float(curated_sec["da_intensity_pct"]), 2)
            fallback_fields.append("da_intensity_pct(annual_report_curated)")
        elif previous_record and previous_record.get("da_intensity_pct") is not None:
            da_intensity_pct = round(float(previous_record["da_intensity_pct"]), 2)
            fallback_fields.append("da_intensity_pct(prior_snapshot)")

    # 跨景氣週期 (3Y-4Y) 平均毛利率與營業利益率
    ttc_gm, ttc_om = _compute_through_the_cycle_margins(history_panel, gross_margin_pct, operating_margin_pct)

    # Phase 4: 真實公開市場股價、52 週區間、估值倍數與景氣高點低 P/E 陷阱防呆
    valuation_scope = resolve_valuation_scope("yfinance_live", yf_ticker, entity_scope, node_id)
    split_pe_note: Optional[str] = None
    if valuation_scope == "PRIVATE_NO_QUOTE":
        val_fields = empty_private_valuation_fields()
    else:
        raw_fpe_pre_guard = _bounded_float(info.get("forwardPE"), max_abs=1e6, decimals=2)
        val_fields = extract_live_valuation_fields(info)
        if raw_fpe_pre_guard is not None and val_fields["forward_pe"] is None:
            split_pe_note = _detect_recent_split_corrupted_forward_pe(
                info=info,
                forward_pe=raw_fpe_pre_guard,
                trailing_pe=val_fields["trailing_pe"],
                ev_to_ebitda=val_fields["ev_to_ebitda"],
            )
        val_fields["valuation_scope"] = valuation_scope
        val_fields["cyclical_peak_trap"] = compute_cyclical_peak_trap(
            valuation_scope=valuation_scope,
            operating_margin_pct=operating_margin_pct,
            through_the_cycle_om_pct=ttc_om,
            forward_pe=val_fields["forward_pe"],
            trailing_pe=val_fields["trailing_pe"],
        )

    notes: List[str] = [
        f"Yahoo Finance live ({yf_ticker}, basis={ttm_basis}, trade={trade_ccy}, fin={fin_ccy}, period={fiscal_period})"
    ]
    if struct.get("scope_note"):
        notes.append(struct["scope_note"])
    if node_id in ZERO_INVENTORY_NODES:
        notes.append("DIO=0.0 reflects asset-light IP/EDA/digital model with zero physical semiconductor inventory")
    if split_pe_note:
        notes.append(split_pe_note)
    if fallback_fields:
        notes.append("Fallback fields: " + ", ".join(fallback_fields))

    return {
        "node_id": node_id,
        "ticker": yf_ticker,
        "yf_ticker": yf_ticker,
        "exchange": infer_exchange(yf_ticker, info),
        "name_zh": node["name_zh"],
        "name_en": node["name_en"],
        "headquarters_country": country,
        "entity_scope": entity_scope,
        "segment_revenue_ratio": segment_revenue_ratio,
        "segment_gross_margin_pct": seg_gm_override,
        "segment_operating_margin_pct": seg_om_override,
        "is_idm": is_idm,
        "market_cap_usd_bil": mcap_usd_bil,
        "annual_revenue_usd_bil": annual_revenue_usd_bil,
        "gross_margin_pct": gross_margin_pct,
        "operating_margin_pct": operating_margin_pct,
        "through_the_cycle_gm_pct": ttc_gm,
        "through_the_cycle_om_pct": ttc_om,
        "rd_intensity_pct": rd_intensity_pct,
        "inventory_days": inventory_days,
        "capex_intensity_pct": capex_intensity_pct,
        "da_intensity_pct": da_intensity_pct,
        **val_fields,
        "moat_tier": struct.get("moat_tier", "NARROW_MOAT"),
        "moat_type": struct.get("moat_type", "半導體供應鏈關鍵技術護城河"),
        "geopolitical_status": struct.get("geopolitical_status", "CLEAN"),
        "geopolitical_note": struct.get("geopolitical_note"),
        "capex_cyclicality": struct.get("capex_cyclicality", "MEDIUM"),
        "high_concentration_customer": struct.get("high_concentration_customer"),
        "data_source": "yfinance_live",
        "ttm_basis": ttm_basis,
        "fiscal_period": fiscal_period,
        "fetched_at": fetched_at_iso,
        "source_note": " | ".join(notes),
        "history": history_panel,
    }


def evaluate_strict_gate(
    records: Dict[str, Dict[str, Any]],
    previous_records: Dict[str, Dict[str, Any]],
    fresh_live_count: int,
    expected_total: int = 101,
    min_live_count: int = DEFAULT_STRICT_GATE_MIN_LIVE,
) -> Tuple[bool, List[str]]:
    """
    嚴格異常閘門 (--strict-gate)：
    在覆寫 financials_snapshot.json 或送出自動化 PR 前，強制驗證：
    1. 企業總筆數精確為 expected_total (101)
    2. 本次即時 yfinance 成功更新家數 >= min_live_count (預設 85/93)
    3. 所有非公開/已下市主體 (PRIVATE_NO_QUOTE) 估值欄位嚴格為 None 且 cyclical_peak_trap=False
    4. 所有 52 週股價位階落在 [0, 100]、核心財務與估值欄位皆無 NaN/Inf 且符合合理邊界
    5. cyclical_peak_trap 旗標與嚴格公式一致
    6. 上市企業股價覆蓋率 >= min_live_count 且無系統性匯率/市值集體異常跳變
    """
    errors: List[str] = []

    if len(records) != expected_total:
        errors.append(f"Total company count mismatch: got {len(records)}, expected {expected_total}")

    if fresh_live_count < min_live_count:
        errors.append(
            f"Fresh live yfinance ticker success count {fresh_live_count} is below strict gate threshold ({min_live_count})"
        )

    listed_records = 0
    priced_listed_records = 0
    extreme_mcap_jumps: List[str] = []

    for nid, rec in records.items():
        vscope = rec.get("valuation_scope")
        if vscope not in ("STANDALONE_EQUITY", "PARENT_EQUITY", "PRIVATE_NO_QUOTE"):
            errors.append(f"{nid}: invalid valuation_scope={vscope!r}")
            continue

        expected_vscope = resolve_valuation_scope(
            str(rec.get("data_source") or ""),
            rec.get("ticker"),
            str(rec.get("entity_scope") or "CONSOLIDATED"),
            nid,
        )
        if vscope != expected_vscope:
            errors.append(
                f"{nid}: valuation_scope={vscope!r} disagrees with expected {expected_vscope!r}"
            )

        # 核心財務有限性與邊界檢查
        rev = _safe_float(rec.get("annual_revenue_usd_bil"))
        gm = _safe_float(rec.get("gross_margin_pct"))
        om = _safe_float(rec.get("operating_margin_pct"))
        if rev is None or rev <= 0.0:
            errors.append(f"{nid}: invalid annual_revenue_usd_bil={rec.get('annual_revenue_usd_bil')!r}")
        if gm is None or gm < -500.0 or gm > 100.0:
            errors.append(f"{nid}: out-of-range gross_margin_pct={rec.get('gross_margin_pct')!r}")
        if om is None or om < -500.0 or om > 100.0:
            errors.append(f"{nid}: out-of-range operating_margin_pct={rec.get('operating_margin_pct')!r}")

        hist_rows = rec.get("history")
        if not isinstance(hist_rows, list) or len(hist_rows) < 2:
            errors.append(
                f"{nid}: missing multi-year history panel (got {len(hist_rows) if isinstance(hist_rows, list) else 0} rows, min 2)"
            )

        # 數值估值欄位不得含 NaN/Inf
        for nk in VALUATION_NUMERIC_KEYS:
            raw_v = rec.get(nk)
            if raw_v is not None and _safe_float(raw_v) is None:
                errors.append(f"{nid}: non-finite valuation field {nk}={raw_v!r}")

        if vscope == "PRIVATE_NO_QUOTE":
            for vk in VALUATION_NULLABLE_KEYS:
                if rec.get(vk) is not None:
                    errors.append(f"{nid}: PRIVATE_NO_QUOTE must have {vk}=None (got {rec.get(vk)!r})")
            if bool(rec.get("cyclical_peak_trap")):
                errors.append(f"{nid}: PRIVATE_NO_QUOTE must have cyclical_peak_trap=False")
        else:
            listed_records += 1
            raw_px = rec.get("share_price_local")
            px = _safe_float(raw_px)
            mcap = _safe_float(rec.get("market_cap_usd_bil"))
            if raw_px is not None and (px is None or px <= 0.0):
                errors.append(f"{nid}: non-positive share_price_local={raw_px!r}")
            if px is not None and px > 0.0 and mcap is not None and mcap > 0.0:
                priced_listed_records += 1

            w_lo = _safe_float(rec.get("week_52_low"))
            w_hi = _safe_float(rec.get("week_52_high"))
            if (w_lo is not None and w_lo <= 0.0) or (w_hi is not None and w_hi <= 0.0):
                errors.append(f"{nid}: non-positive 52-week bounds low={w_lo!r}, high={w_hi!r}")
            elif w_lo is not None and w_hi is not None and w_lo > w_hi:
                errors.append(f"{nid}: inverted 52-week range low={w_lo} > high={w_hi}")

            pos = rec.get("price_52w_position_pct")
            if pos is not None:
                pos_f = _safe_float(pos)
                if pos_f is None or pos_f < 0.0 or pos_f > 100.0:
                    errors.append(f"{nid}: price_52w_position_pct={pos!r} out of [0, 100]")

            expected_trap = compute_cyclical_peak_trap(
                vscope,
                rec.get("operating_margin_pct"),
                rec.get("through_the_cycle_om_pct"),
                rec.get("forward_pe"),
                rec.get("trailing_pe"),
            )
            if bool(rec.get("cyclical_peak_trap")) != expected_trap:
                errors.append(
                    f"{nid}: cyclical_peak_trap={rec.get('cyclical_peak_trap')} disagrees with formula ({expected_trap})"
                )

            prev = previous_records.get(nid)
            if (
                prev
                and prev.get("ticker") == rec.get("ticker")
                and mcap is not None
                and mcap > 0.0
            ):
                prev_mcap = _safe_float(prev.get("market_cap_usd_bil"))
                if prev_mcap is not None and prev_mcap > 0.0:
                    ratio = mcap / prev_mcap
                    if ratio > 5.0 or ratio < 0.2:
                        extreme_mcap_jumps.append(f"{nid}({prev_mcap:.1f}B->{mcap:.1f}B)")

    min_priced_required = min(min_live_count, listed_records)
    if priced_listed_records < min_priced_required:
        errors.append(
            f"Listed companies with valid share price & market cap ({priced_listed_records}/{listed_records}) "
            f"below threshold ({min_priced_required})"
        )

    if len(extreme_mcap_jumps) >= 15:
        errors.append(
            f"Systemic market-cap anomaly detected across {len(extreme_mcap_jumps)} companies (>5x or <0.2x vs prior snapshot): "
            + ", ".join(extreme_mcap_jumps[:8])
        )

    return len(errors) == 0, errors


def build_refresh_summary_markdown(
    records: Dict[str, Dict[str, Any]],
    previous_records: Dict[str, Dict[str, Any]],
    metadata: Dict[str, Any],
    gate_passed: bool,
    gate_errors: List[str],
    retained_nodes: List[Tuple[str, str]],
) -> str:
    """
    產生供 GitHub Actions PR 內文與 $GITHUB_STEP_SUMMARY 使用之結構化 Markdown 差異摘要報告：
    包含更新筆數、備援筆數、Valuation Scope 分布、Top 10 估值異動、Top 10 營益率異動與景氣高點警示清單。
    """
    gen_at = metadata.get("generated_at", "")
    as_of_date = str(gen_at)[:10] if gen_at else "N/A"
    v_counts = metadata.get("valuation_scope_counts", {})
    gate_badge = "PASS" if gate_passed else "FAIL"

    lines: List[str] = [
        f"## Weekly Financials & Valuation Refresh Summary ({as_of_date})",
        "",
        "| Metric | Value |",
        "| --- | --- |",
        f"| Generated At (UTC) | `{gen_at}` |",
        f"| Strict Anomaly Gate | **{gate_badge}** |",
        f"| Total Companies | {metadata.get('total_companies', len(records))} |",
        f"| Fresh Live Updated (`yfinance_live`) | {metadata.get('fresh_live_count', 0)} |",
        f"| Retained Prior Snapshot Fallback | {metadata.get('retained_fallback_count', len(retained_nodes))} |",
        f"| Curated Private / Delisted (`annual_report_curated`) | {metadata.get('curated_count', 0)} |",
        f"| Valuation Scope (`STANDALONE` / `PARENT` / `PRIVATE`) | "
        f"{v_counts.get('STANDALONE_EQUITY', 0)} / {v_counts.get('PARENT_EQUITY', 0)} / {v_counts.get('PRIVATE_NO_QUOTE', 0)} |",
        f"| Cyclical Peak Traps Flagged | {metadata.get('cyclical_trap_count', 0)} |",
        "",
    ]

    if gate_errors:
        lines.append("### Strict Gate Violations")
        lines.append("")
        for err in gate_errors:
            lines.append(f"- {err}")
        lines.append("")

    # Top 10 Valuation Movers (prioritize Forward P/E % delta when prior exists, else Market Cap % delta)
    val_movers: List[Tuple[float, str, str, str, str, str, float]] = []
    for nid, rec in records.items():
        if rec.get("valuation_scope") == "PRIVATE_NO_QUOTE":
            continue
        prev = previous_records.get(nid)
        if not prev or prev.get("ticker") != rec.get("ticker"):
            continue

        cur_fpe = _safe_float(rec.get("forward_pe"))
        prev_fpe = _safe_float(prev.get("forward_pe"))
        if cur_fpe is not None and prev_fpe is not None and prev_fpe > 0.0 and cur_fpe > 0.0:
            pct = ((cur_fpe - prev_fpe) / prev_fpe) * 100.0
            if abs(pct) >= 1e-6:
                val_movers.append(
                    (abs(pct), nid, str(rec.get("ticker") or ""), "Forward P/E", f"{prev_fpe:.2f}x", f"{cur_fpe:.2f}x", pct)
                )
            continue

        cur_mcap = _safe_float(rec.get("market_cap_usd_bil"))
        prev_mcap = _safe_float(prev.get("market_cap_usd_bil"))
        if cur_mcap is not None and prev_mcap is not None and prev_mcap > 0.0 and cur_mcap > 0.0:
            pct = ((cur_mcap - prev_mcap) / prev_mcap) * 100.0
            if abs(pct) >= 1e-6:
                val_movers.append(
                    (abs(pct), nid, str(rec.get("ticker") or ""), "Market Cap", f"${prev_mcap:.2f}B", f"${cur_mcap:.2f}B", pct)
                )

    val_movers.sort(key=lambda x: x[0], reverse=True)
    lines.append("### Top 10 Valuation Movers vs Prior Snapshot")
    lines.append("")
    if val_movers:
        lines.append("| Company (`node_id`) | Ticker | Metric | Prior | New | Change |")
        lines.append("| --- | --- | --- | ---: | ---: | ---: |")
        for _, nid, ticker, metric, p_str, c_str, pct in val_movers[:10]:
            name = records[nid].get("name_zh", nid)
            lines.append(f"| {name} (`{nid}`) | `{ticker}` | {metric} | {p_str} | {c_str} | {pct:+.2f}% |")
    else:
        lines.append("_No material valuation changes detected vs prior snapshot._")
    lines.append("")

    # Top 10 Margin Movers (by |Δ Operating Margin pp|, fallback to GM pp)
    margin_movers: List[Tuple[float, str, str, float, float, float, Optional[float]]] = []
    for nid, rec in records.items():
        prev = previous_records.get(nid)
        if not prev or prev.get("ticker") != rec.get("ticker"):
            continue
        cur_om = _safe_float(rec.get("operating_margin_pct"))
        prev_om = _safe_float(prev.get("operating_margin_pct"))
        cur_gm = _safe_float(rec.get("gross_margin_pct"))
        prev_gm = _safe_float(prev.get("gross_margin_pct"))
        if cur_om is not None and prev_om is not None:
            d_om = cur_om - prev_om
            d_gm = (cur_gm - prev_gm) if (cur_gm is not None and prev_gm is not None) else None
            if abs(d_om) >= 1e-6:
                margin_movers.append(
                    (abs(d_om), nid, str(rec.get("ticker") or ""), prev_om, cur_om, d_om, d_gm)
                )

    margin_movers.sort(key=lambda x: x[0], reverse=True)
    lines.append("### Top 10 Operating Margin Movers vs Prior Snapshot")
    lines.append("")
    if margin_movers:
        lines.append("| Company (`node_id`) | Ticker | Prior OM% | New OM% | ΔOM (pp) | ΔGM (pp) |")
        lines.append("| --- | --- | ---: | ---: | ---: | ---: |")
        for _, nid, ticker, p_om, c_om, d_om, d_gm in margin_movers[:10]:
            name = records[nid].get("name_zh", nid)
            d_gm_str = f"{d_gm:+.2f} pp" if d_gm is not None else "N/A"
            lines.append(f"| {name} (`{nid}`) | `{ticker}` | {p_om:.2f}% | {c_om:.2f}% | {d_om:+.2f} pp | {d_gm_str} |")
    else:
        lines.append("_No operating margin changes detected vs prior snapshot._")
    lines.append("")

    # Cyclical Peak Trap Watchlist
    traps = [rec for rec in records.values() if rec.get("cyclical_peak_trap")]
    traps.sort(
        key=lambda r: float(r.get("operating_margin_pct", 0.0)) - float(r.get("through_the_cycle_om_pct", 0.0)),
        reverse=True,
    )
    lines.append(f"### Cyclical Peak Trap Watchlist ({len(traps)} companies)")
    lines.append("")
    if traps:
        lines.append("| Company | Ticker | Scope | OM% | TTC OM% | Spread | Eff. P/E | 52W Pos% |")
        lines.append("| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |")
        for r in traps:
            om = float(r.get("operating_margin_pct") or 0.0)
            ttc = float(r.get("through_the_cycle_om_pct") or 0.0)
            fpe = _safe_float(r.get("forward_pe"))
            tpe = _safe_float(r.get("trailing_pe"))
            eff_pe = fpe if (fpe is not None and fpe > 0) else tpe
            pe_str = f"{eff_pe:.2f}x" if eff_pe is not None else "N/A"
            pos = _safe_float(r.get("price_52w_position_pct"))
            pos_str = f"{pos:.1f}%" if pos is not None else "N/A"
            lines.append(
                f"| {r['name_zh']} (`{r['node_id']}`) | `{r['ticker']}` | `{r['valuation_scope']}` | "
                f"{om:.1f}% | {ttc:.1f}% | {om - ttc:+.1f} pp | {pe_str} | {pos_str} |"
            )
    else:
        lines.append("_No companies currently trigger the cyclical peak trap guardrail._")
    lines.append("")

    if retained_nodes:
        lines.append(f"### Retained Prior Snapshot Fallbacks ({len(retained_nodes)})")
        lines.append("")
        for nid, reason in retained_nodes:
            lines.append(f"- `{nid}`: {reason}")
        lines.append("")

    return "\n".join(lines).strip() + "\n"


def run_etl(
    strict_gate: bool = False,
    summary_markdown_path: Optional[Path] = None,
    min_live_count: int = DEFAULT_STRICT_GATE_MIN_LIVE,
) -> Dict[str, Any]:
    fetched_at_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    print(f"[+] Starting Automated 4Q GAAP TTM + 3Y-4Y Panel + Market Valuation ETL at {fetched_at_iso}")

    with open(NODES_SEED_PATH, "r", encoding="utf-8") as f:
        nodes = json.load(f)

    print("[+] Fetching live FX rates from Yahoo Finance...")
    fx_per_usd = fetch_fx_rates_per_usd()
    print(f"    FX rates (per 1 USD): {fx_per_usd}")

    existing_companies: Dict[str, Dict[str, Any]] = {}
    if SNAPSHOT_OUT_PATH.exists():
        try:
            with open(SNAPSHOT_OUT_PATH, "r", encoding="utf-8") as f:
                existing_companies = json.load(f).get("companies", {})
        except Exception:
            existing_companies = {}

    ticker_cache: Dict[str, Dict[str, Any]] = {}
    records: Dict[str, Dict[str, Any]] = {}
    live_count = 0
    fresh_live_count = 0
    retained_fallback_count = 0
    curated_count = 0
    basis_counts: Dict[str, int] = {}
    valuation_scope_counts: Dict[str, int] = {
        "STANDALONE_EQUITY": 0,
        "PARENT_EQUITY": 0,
        "PRIVATE_NO_QUOTE": 0,
    }
    cyclical_trap_count = 0
    retained_nodes: List[Tuple[str, str]] = []

    for idx, node in enumerate(nodes, start=1):
        nid = node["node_id"]
        ticker = str(node.get("metadata", {}).get("ticker") or "PRIVATE")

        raw: Optional[Dict[str, Any]] = None
        is_curated = nid in CURATED_ANNUAL_REPORT_DATA or ticker == "PRIVATE"
        if is_curated:
            raw = None
        else:
            if ticker not in ticker_cache:
                raw = fetch_ticker_raw(ticker)
                ticker_cache[ticker] = raw
                time.sleep(0.30)
            else:
                raw = ticker_cache[ticker]

        prev_rec = existing_companies.get(nid)
        if prev_rec and prev_rec.get("ticker") != ticker and not (
            ticker.endswith(".TW") and prev_rec.get("ticker") == ticker[:-3] + ".TWO"
        ):
            # 若實體分拆或更換上市代碼 (如 DuPont DD -> Qnity Q)，禁止回退至舊主體財報快照
            prev_rec = None

        rec = build_company_record(
            node,
            raw,
            fx_per_usd,
            fetched_at_iso,
            previous_record=prev_rec,
        )
        records[nid] = rec

        if is_curated or rec["data_source"] == "annual_report_curated":
            curated_count += 1
        elif raw and raw.get("ok"):
            live_count += 1
            fresh_live_count += 1
        else:
            live_count += 1
            retained_fallback_count += 1
            retained_nodes.append((nid, str((raw or {}).get("error") or "live fetch unavailable")))

        b = rec.get("ttm_basis", "unknown")
        basis_counts[b] = basis_counts.get(b, 0) + 1
        vscope = rec.get("valuation_scope", "PRIVATE_NO_QUOTE")
        valuation_scope_counts[vscope] = valuation_scope_counts.get(vscope, 0) + 1
        if rec.get("cyclical_peak_trap"):
            cyclical_trap_count += 1

        fpe_str = f"{rec['forward_pe']:6.1f}x" if rec.get("forward_pe") is not None else "    N/A"
        pos_str = (
            f"{rec['price_52w_position_pct']:5.1f}%"
            if rec.get("price_52w_position_pct") is not None
            else "   N/A"
        )
        trap_flag = " [TRAP]" if rec.get("cyclical_peak_trap") else ""
        print(
            f"[{idx:03d}/{len(nodes)}] {nid:24s} | {rec['ticker']:10s} | {b:21s} | "
            f"Rev=${rec['annual_revenue_usd_bil']:7.2f}B | OM={rec['operating_margin_pct']:6.1f}% | "
            f"FwdPE={fpe_str} | 52W={pos_str} | VScope={vscope}{trap_flag}"
        )

    metadata = {
        "schema_version": "2.2.0",
        "generated_at": fetched_at_iso,
        "fx_rates_per_usd": fx_per_usd,
        "total_companies": len(records),
        "live_count": live_count,
        "fresh_live_count": fresh_live_count,
        "retained_fallback_count": retained_fallback_count,
        "curated_count": curated_count,
        "ttm_basis_counts": basis_counts,
        "valuation_scope_counts": valuation_scope_counts,
        "cyclical_trap_count": cyclical_trap_count,
    }

    gate_passed, gate_errors = evaluate_strict_gate(
        records=records,
        previous_records=existing_companies,
        fresh_live_count=fresh_live_count,
        expected_total=len(nodes),
        min_live_count=min_live_count,
    )

    if summary_markdown_path is not None:
        md_report = build_refresh_summary_markdown(
            records=records,
            previous_records=existing_companies,
            metadata=metadata,
            gate_passed=gate_passed,
            gate_errors=gate_errors,
            retained_nodes=retained_nodes,
        )
        summary_markdown_path.parent.mkdir(parents=True, exist_ok=True)
        with open(summary_markdown_path, "w", encoding="utf-8") as mf:
            mf.write(md_report)
        print(f"[+] Wrote Markdown diff summary to: {summary_markdown_path}")

    if strict_gate and not gate_passed:
        print("\n[!] STRICT ANOMALY GATE FAILED — snapshot NOT overwritten:")
        for err in gate_errors:
            print(f"    - {err}")
        raise SystemExit(1)

    snapshot = {
        "metadata": metadata,
        "companies": records,
    }

    SNAPSHOT_OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    with open(SNAPSHOT_OUT_PATH, "w", encoding="utf-8") as f:
        json.dump(snapshot, f, ensure_ascii=False, indent=2)

    print(f"\n[+] Saved financials snapshot to: {SNAPSHOT_OUT_PATH}")
    print(
        f"    Total: {len(records)} | fresh_live: {fresh_live_count} | "
        f"retained_fallback: {retained_fallback_count} | curated: {curated_count}"
    )
    print(f"    Valuation scopes: {valuation_scope_counts} | Cyclical traps: {cyclical_trap_count}")
    print(f"    TTM basis breakdown: {basis_counts}")
    return snapshot


def parse_args(argv: Optional[List[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Automated 4Q GAAP TTM + 3Y-4Y Panel + Market Valuation ETL (yfinance)"
    )
    parser.add_argument(
        "--strict-gate",
        action="store_true",
        help="Fail with non-zero exit code if live listed ticker success count < threshold or sanity checks fail.",
    )
    parser.add_argument(
        "--min-live-count",
        type=int,
        default=DEFAULT_STRICT_GATE_MIN_LIVE,
        help=f"Minimum fresh live yfinance ticker successes required under --strict-gate (default: {DEFAULT_STRICT_GATE_MIN_LIVE}).",
    )
    parser.add_argument(
        "--summary-markdown",
        type=str,
        default=None,
        help="Optional path to write a Markdown diff summary report vs prior financials_snapshot.json.",
    )
    return parser.parse_args(argv)


def main(argv: Optional[List[str]] = None) -> int:
    args = parse_args(argv)
    summary_path = Path(args.summary_markdown) if args.summary_markdown else None
    run_etl(
        strict_gate=bool(args.strict_gate),
        summary_markdown_path=summary_path,
        min_live_count=int(args.min_live_count),
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
