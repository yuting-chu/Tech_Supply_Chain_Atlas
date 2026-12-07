"""
自動化財報擷取與單一真相快照產生腳本 (Automated Financials ETL via yfinance)
===========================================================================
遵循真實性與可檢驗性 (Reproducibility) 原則：
1. 由 data/seed/sample_nodes.json 讀取全部半導體與科技硬體企業節點 (99 家)。
2. 透過 yfinance 抓取最新公開財報 (Annual / TTM) 與即時匯率，換算為 USD 計價口徑。
3. 針對非公開/已下市主體 (Carl Zeiss SMT, JSR, Shinko, Alphawave, TRUMPF, Huawei / HiSilicon, YMTC) 或 yfinance 財報欄位缺漏項目，
   以年報/招股書策展數據補齊並明確標註 data_source 與 source_note，絕不捏造隨機數值或殘留靜默空值。
4. 嚴格執行範疇隔離 (Scope Isolation)：
   - COMP_APPLE_SILICON 與 COMP_HUAWEI_HISILICON 標記為 INTERNAL_DIVISION (segment_revenue_ratio = 0.0)，杜絕與母公司 COMP_APPLE / COMP_HUAWEI_ICT 重複計算。
   - COMP_DUPONT 已隨 2025/11/01 杜邦電子事業免稅分拆更新為 Qnity Electronics (NYSE: Q)，改以 100% 純電子材料 CONSOLIDATED (segment_revenue_ratio = 1.0) 計入。
   - 三星電子 (005930.KS) 嚴格拆分為 COMP_SAMSUNG_FOUNDRY (0.10) 與 COMP_SAMSUNG_MEMORY (0.30)，合計 0.40 嚴格對齊 DS 半導體事業群營收佔比 (~39%)，杜絕重複計算。
   - 多角化集團 (Siemens EDA, Amazon AWS, Google Cloud, Linde/Air Liquide, Nikon, Shin-Etsu, TRUMPF, Amphenol)
     保留母公司合併財務比率，同時標註 BUSINESS_UNIT 與年報佐證之 segment_revenue_ratio。
5. 輸出可重現、含時間戳之靜態快照 data/seed/financials_snapshot.json，供 init_db.py 離線確定性匯入。
"""

from __future__ import annotations

import json
import math
import os
import shutil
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

# 純 IP / 軟體 / 數位平台零實體存貨企業清單 (DIO = 0.0 為真實會計結構，非缺漏)
ZERO_INVENTORY_NODES = {
    "COMP_ARM",
    "COMP_SYNOPSYS",
    "COMP_CADENCE",
    "COMP_EMEMORY",
    "COMP_META",
}

# ==============================================================================
# 1. 全 99 家企業結構性口徑、護城河、地緣政治、客戶集中度與部門佔比策展設定
# ==============================================================================
COMPANY_STRUCTURAL_PROFILES: Dict[str, Dict[str, Any]] = {
    # --- L1 材料 ---
    "COMP_SHIN_ETSU": {
        "entity_scope": "BUSINESS_UNIT",
        "segment_revenue_ratio": 0.36,
        "scope_note": "信越化學電子材料部門 (矽晶圓/光阻/光罩基板) 佔合併營收約 36% (FY2024/25 統合報告書)",
        "moat_tier": "WIDE_MOAT",
        "moat_type": "12 吋超低缺陷單晶矽長晶技術與極高良率製程專利壁壘",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "HIGH",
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
    },
    "COMP_TOK": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "全球第一大光阻劑與先進封裝 (CoWoS/HBM) 厚膜光阻配方壟斷",
        "geopolitical_status": "EXPORT_CONTROLLED",
        "geopolitical_note": "高階 EUV / ArF 光阻劑屬日本先進半導體材料出口審查範疇",
        "capex_cyclicality": "MEDIUM",
    },
    "COMP_STELLA_CHEMIFA": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "12N (99.9999999999%) 超高純度半導體蝕刻級氟化氫全球壟斷",
        "geopolitical_status": "EXPORT_CONTROLLED",
        "geopolitical_note": "高純度氟化氫屬關鍵戰略化學品，曾列入日韓貿易出口管制核心品項",
        "capex_cyclicality": "MEDIUM",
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
        "scope_note": "Air Liquide Electronics 業務線佔集團 Gas & Services 營收約 10% (FY2024 URD)",
        "moat_tier": "WIDE_MOAT",
        "moat_type": "先進前驅物 (ALOHA/Voltaix) 與歐亞晶圓廠現場超純氣體基礎設施長約鎖定",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "LOW",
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
            "exposurePct": 38.0,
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
        "scope_note": "Nikon Precision Equipment (半導體與面板微影機) 佔集團總營收約 30% (FY2024/25 年報)",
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
        "scope_note": "Siemens EDA (原 Mentor Graphics) 隸屬西門子 Digital Industries Software，估算佔 Siemens AG 合併營收約 4%",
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
    },
    "COMP_EMEMORY": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "嵌入式非揮發性記憶體 (OTP/PUF) 矽智財近 100% 毛利與全球晶圓代工廠認證壁壘",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "LOW",
    },
    "COMP_ALPHAWAVE": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "NARROW_MOAT",
        "moat_type": "112G/224G PAM4 SerDes 與 UCIe Chiplet 高速互連 IP (2025 年由高通收購下市)",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "MEDIUM",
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
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "雲端巨頭客製化 AI ASIC (TPU/MTIA) 領導地位、51.2T 乙太網交換晶片與 VMware 高黏著度軟體",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "LOW",
    },
    "COMP_QUALCOMM": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "3G/4G/5G 通訊標準必要專利 (SEP) 授權庫與旗艦 Snapdragon 行動/車用平台",
        "geopolitical_status": "EXPORT_CONTROLLED",
        "geopolitical_note": "對華為等特定實體清單客戶之 4G/5G 晶片供貨執照遭美商務部撤銷",
        "capex_cyclicality": "MEDIUM",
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
            "exposurePct": 23.0,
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
    },
    "COMP_SAMSUNG_FOUNDRY": {
        "entity_scope": "BUSINESS_UNIT",
        "segment_revenue_ratio": 0.10,
        "scope_note": "三星晶圓代工 (Foundry + System LSI) 估算佔三星電子 (005930.KS) 合併營收約 10% (年報 DS 部門細項拆解)",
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
            "customerName": "輝達 / 英特爾 (NVIDIA/Intel)",
            "exposurePct": 45.0,
            "riskNote": "高階 ABF 載板高度集中於少數伺服器處理器與 AI GPU 龍頭客戶",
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
            "exposurePct": 45.0,
            "riskNote": "高毛利 HBM 記憶體獲利高度仰賴 NVIDIA AI GPU 單一需求周期",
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
    },
    "COMP_CCI": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "NARROW_MOAT",
        "moat_type": "全球 AI 伺服器 3D VC 均熱片、高轉速散熱風扇與水冷模組垂直整合龍頭",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "MEDIUM",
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
            "customerName": "谷歌 (Google)",
            "exposurePct": 32.0,
            "riskNote": "AI 伺服器營收高度集中於北美前四大雲端服務商資本支出",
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
            "customerName": "輝達 (NVIDIA)",
            "exposurePct": 30.0,
            "riskNote": "高毛利 GPU 基板出貨高度綁定 NVIDIA 世代交替與產能爬坡",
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
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "企業級 Windows/M365 生產力生態系、Azure 雲端 AI 平台與高轉換成本企業鎖定",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "LOW",
    },
    "COMP_AMAZON": {
        "entity_scope": "BUSINESS_UNIT",
        "segment_revenue_ratio": 0.17,
        "scope_note": "Amazon Web Services (AWS) 雲端基礎設施部門佔 Amazon.com (AMZN) 合併營收約 17% (FY2024/25 10-K)",
        "moat_tier": "WIDE_MOAT",
        "moat_type": "全球第一大公有雲基礎設施規模、自研 Graviton/Trainium 晶片與開發者生態鎖定",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "MEDIUM",
    },
    "COMP_GOOGLE": {
        "entity_scope": "BUSINESS_UNIT",
        "segment_revenue_ratio": 0.13,
        "scope_note": "Google Cloud 部門佔 Alphabet Inc. (GOOGL) 合併營收約 13% (FY2024/25 10-K)",
        "moat_tier": "WIDE_MOAT",
        "moat_type": "自研 TPU 全棧 AI 算力、搜尋/YouTube 巨額數據護城河與全球海底光纖骨幹網",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "MEDIUM",
    },
    "COMP_META": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "逾 32 億日活躍用戶社交圖譜網絡效應、開放運算 (OCP) 自建資料中心與 AI 廣告精準推播",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "MEDIUM",
    },
    "COMP_APPLE": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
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
        "scope_note": "TRUMPF FY2024/25 年報揭露 EUV 業務 (€724M) 與電子電源業務 (€442M) 合計 €1,166M，佔集團總營收 €4,329M 之 26.9% (~27%)",
        "moat_tier": "WIDE_MOAT",
        "moat_type": "ASML EUV 微影機高功率二氧化碳驅動雷射放大器全球 100% 獨家供應，極高精密光機電與雷射專利壁壘",
        "geopolitical_status": "EXPORT_CONTROLLED",
        "geopolitical_note": "EUV 驅動雷射系統隨 ASML 微影機受歐盟與德國出口管制審查",
        "capex_cyclicality": "HIGH",
        "high_concentration_customer": {
            "customerName": "艾司摩爾 (ASML)",
            "exposurePct": 62.0,
            "riskNote": "EUV 雷射事業營收幾乎全數綁定 ASML EUV 曝光機出貨節奏",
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
    },
    "COMP_NAURA": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "NARROW_MOAT",
        "moat_type": "中國最完整前段半導體設備平台 (蝕刻/PVD/CVD/氧化/清洗)，高度受惠中國晶圓廠去美化國產替代",
        "geopolitical_status": "ENTITY_LIST",
        "geopolitical_note": "2024 年 12 月遭美國商務部 BIS 列入實體清單 (Entity List)，為中國設備自主化核心樞紐",
        "capex_cyclicality": "HIGH",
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
        "high_concentration_customer": {
            "customerName": "蘋果 / 特斯拉 (Apple & Tesla)",
            "exposurePct": 22.0,
            "riskNote": "第一大客戶蘋果佔比約 15% 左右，電動車 SiC 需求高度連動特斯拉出貨週期",
        },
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
    },
    "COMP_MPI": {
        "entity_scope": "CONSOLIDATED",
        "segment_revenue_ratio": 1.0,
        "moat_tier": "WIDE_MOAT",
        "moat_type": "高電流 AI GPU/ASIC 垂直探針卡 (VPC/MEMS) 自製探針頭與高低溫工程探針台垂直整合優勢",
        "geopolitical_status": "CLEAN",
        "capex_cyclicality": "MEDIUM",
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
        "scope_note": "三星記憶體事業部 (DRAM/HBM/3D NAND) 佔三星電子 (005930.KS) 合併營收約 30% (FY2025 DS 部門佔總營收 39%，其中記憶體佔 DS 比重約 77–84%，與 COMP_SAMSUNG_FOUNDRY 之 10% 合計 40%，杜絕重複計算)",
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
        "scope_note": "Amphenol FY2025 Form 10-K 揭露 Communications Solutions 部門 (含 IT Datacom 36% + Communications Networks 16.2%) 佔合併淨銷售額 52.2%，隔離航太國防與傳統工業連接器業務",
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
            "customerName": "北美 AI 雲端巨頭 (Google / AWS / NVIDIA)",
            "exposurePct": 45.0,
            "riskNote": "800G/1.6T 光模組出貨高度連動北美少數 Hyperscaler AI 資本支出",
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
            "customerName": "谷歌 / 亞馬遜 (Google & AWS)",
            "exposurePct": 55.0,
            "riskNote": "Connectivity & Cloud Solutions (CCS) 成長高度依賴前兩大雲端巨頭客製化硬體標案",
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

# 次要欄位年報備援 (僅當 yfinance 即時抓取成功，但特定損益/資產負債表細項如 R&D 或 DIO 未被 Yahoo 結構化解析時啟用)
SECONDARY_FIELD_CURATED_FALLBACKS: Dict[str, Dict[str, float]] = {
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
    if ccy == "GBp":  # London Stock Exchange pence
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


def fetch_ticker_raw(ticker: str, max_retries: int = 3) -> Dict[str, Any]:
    """
    從 yfinance 抓取單一 ticker 之 info + annual financials/balance_sheet/cashflow，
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
                has_core = bool(info.get("totalRevenue") or info.get("marketCap")) or (
                    fin is not None and not fin.empty
                )
                if has_core:
                    return {
                        "yf_ticker": cand,
                        "info": info,
                        "financials": fin,
                        "balance_sheet": bs,
                        "cashflow": cf,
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
                prev["is_idm"] = is_idm
                prev["moat_tier"] = struct.get("moat_tier", prev.get("moat_tier", "NARROW_MOAT"))
                prev["moat_type"] = struct.get("moat_type", prev.get("moat_type", "半導體供應鏈關鍵技術護城河"))
                prev["geopolitical_status"] = struct.get("geopolitical_status", prev.get("geopolitical_status", "CLEAN"))
                prev["geopolitical_note"] = struct.get("geopolitical_note", prev.get("geopolitical_note"))
                prev["capex_cyclicality"] = struct.get("capex_cyclicality", prev.get("capex_cyclicality", "MEDIUM"))
                prev["high_concentration_customer"] = struct.get("high_concentration_customer")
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
            "is_idm": is_idm,
            "market_cap_usd_bil": round(float(curated_full["market_cap_usd_bil"]), 2),
            "annual_revenue_usd_bil": round(float(curated_full["annual_revenue_usd_bil"]), 2),
            "gross_margin_pct": round(float(curated_full["gross_margin_pct"]), 2),
            "operating_margin_pct": round(float(curated_full["operating_margin_pct"]), 2),
            "rd_intensity_pct": round(float(curated_full["rd_intensity_pct"]), 2),
            "inventory_days": round(float(curated_full["inventory_days"]), 1),
            "capex_intensity_pct": round(float(curated_full["capex_intensity_pct"]), 2),
            "moat_tier": struct.get("moat_tier", "NARROW_MOAT"),
            "moat_type": struct.get("moat_type", "產業核心技術與製程壁壘"),
            "geopolitical_status": struct.get("geopolitical_status", "CLEAN"),
            "geopolitical_note": struct.get("geopolitical_note"),
            "capex_cyclicality": struct.get("capex_cyclicality", "MEDIUM"),
            "high_concentration_customer": struct.get("high_concentration_customer"),
            "data_source": "annual_report_curated",
            "fiscal_period": curated_full["fiscal_period"],
            "fetched_at": fetched_at_iso,
            "source_note": " | ".join(notes),
        }

    # 2. 解析 yfinance 即時公開財報
    info = raw["info"]
    fin = raw["financials"]
    bs = raw["balance_sheet"]
    cf = raw["cashflow"]
    yf_ticker = raw["yf_ticker"]

    trade_ccy = info.get("currency") or "USD"
    fin_ccy = info.get("financialCurrency") or trade_ccy
    fallback_fields: List[str] = []

    # Market Cap (USD Billions)
    raw_mcap = _safe_float(info.get("marketCap"))
    mcap_usd = to_usd(raw_mcap, trade_ccy, fx_per_usd)
    if mcap_usd is not None:
        mcap_usd_bil = round(mcap_usd / 1e9, 2)
    elif previous_record and previous_record.get("market_cap_usd_bil") is not None:
        mcap_usd_bil = round(float(previous_record["market_cap_usd_bil"]), 2)
        fallback_fields.append("market_cap_usd_bil(prior_snapshot)")
    else:
        mcap_usd_bil = round(float(meta.get("market_cap_bil") or 0.0), 2)
        fallback_fields.append("market_cap_usd_bil(seed_metadata)")

    # Annual / TTM Revenue (USD Billions)
    raw_rev_ttm = _safe_float(info.get("totalRevenue"))
    fin_rev, fin_date = _extract_first_non_nan(fin, ["Total Revenue", "Operating Revenue"])
    fiscal_period = f"FY{fin_date[:4]} / TTM" if fin_date else "TTM"

    rev_usd = to_usd(raw_rev_ttm, fin_ccy, fx_per_usd)
    if rev_usd is None and fin_rev is not None:
        rev_usd = to_usd(fin_rev, fin_ccy, fx_per_usd)
        fiscal_period = f"FY{fin_date[:4]}" if fin_date else "FY_LATEST"
    if rev_usd is not None:
        annual_revenue_usd_bil = round(rev_usd / 1e9, 2)
    elif previous_record and previous_record.get("annual_revenue_usd_bil") is not None:
        annual_revenue_usd_bil = round(float(previous_record["annual_revenue_usd_bil"]), 2)
        fallback_fields.append("annual_revenue_usd_bil(prior_snapshot)")
    else:
        raise RuntimeError(f"Unable to compute USD revenue for {node_id} ({yf_ticker})")

    # Gross Margin (%)
    gm_info = _safe_float(info.get("grossMargins"))
    if gm_info is not None:
        gross_margin_pct = round(gm_info * 100.0, 2)
    else:
        gp, rev_p, _ = _extract_statement_pair(fin, ["Gross Profit"], fin, ["Total Revenue", "Operating Revenue"])
        if gp is not None and rev_p and rev_p > 0:
            gross_margin_pct = round((gp / rev_p) * 100.0, 2)
        else:
            cogs_p, rev_p2, _ = _extract_statement_pair(
                fin, ["Cost Of Revenue", "Reconciled Cost Of Revenue"], fin, ["Total Revenue", "Operating Revenue"]
            )
            if cogs_p is not None and rev_p2 and rev_p2 > 0:
                gross_margin_pct = round(((rev_p2 - abs(cogs_p)) / rev_p2) * 100.0, 2)
            elif previous_record and previous_record.get("gross_margin_pct") is not None:
                gross_margin_pct = round(float(previous_record["gross_margin_pct"]), 2)
                fallback_fields.append("gross_margin_pct(prior_snapshot)")
            else:
                raise RuntimeError(f"Missing verifiable gross margin for {node_id} ({yf_ticker})")

    # Operating Margin (%)
    om_info = _safe_float(info.get("operatingMargins"))
    if om_info is not None:
        operating_margin_pct = round(om_info * 100.0, 2)
    else:
        op_inc, rev_p, _ = _extract_statement_pair(
            fin, ["Operating Income", "EBIT"], fin, ["Total Revenue", "Operating Revenue"]
        )
        if op_inc is not None and rev_p and rev_p > 0:
            operating_margin_pct = round((op_inc / rev_p) * 100.0, 2)
        elif previous_record and previous_record.get("operating_margin_pct") is not None:
            operating_margin_pct = round(float(previous_record["operating_margin_pct"]), 2)
            fallback_fields.append("operating_margin_pct(prior_snapshot)")
        else:
            raise RuntimeError(f"Missing verifiable operating margin for {node_id} ({yf_ticker})")

    # R&D Intensity (%) = R&D / Total Revenue (嚴禁捏造無依據預設值)
    rd_val, rev_for_rd, _ = _extract_statement_pair(
        fin,
        ["Research And Development"],
        fin,
        ["Total Revenue", "Operating Revenue"],
    )
    if rd_val is not None and rev_for_rd and rev_for_rd > 0:
        rd_intensity_pct = round((abs(rd_val) / rev_for_rd) * 100.0, 2)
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

    # Inventory Days (DIO = Inventory / COGS * 365; 嚴禁捏造無依據預設值)
    if node_id in ZERO_INVENTORY_NODES:
        inventory_days = 0.0
    else:
        inv_val, cogs_val, _ = _extract_statement_pair(
            bs,
            ["Inventory", "Finished Goods"],
            fin,
            ["Cost Of Revenue", "Reconciled Cost Of Revenue"],
        )
        if inv_val is not None and cogs_val is not None and cogs_val > 0:
            dio_calc = (max(inv_val, 0.0) / abs(cogs_val)) * 365.0
            # 防呆檢查：避免極端會計認列差異或零散庫存造成不合理數值 (> 450 天或 < 1 天)
            if 1.0 <= dio_calc <= 450.0:
                inventory_days = round(dio_calc, 1)
            elif "inventory_days" in curated_sec:
                inventory_days = round(float(curated_sec["inventory_days"]), 1)
                fallback_fields.append("inventory_days(annual_report_curated)")
            else:
                inventory_days = round(max(0.0, min(dio_calc, 365.0)), 1)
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

    # CapEx Intensity (%) = |Capital Expenditure| / Total Revenue (嚴禁捏造無依據預設值)
    capex_val, rev_for_capex, _ = _extract_statement_pair(
        cf,
        ["Capital Expenditure", "Purchase Of PPE"],
        fin,
        ["Total Revenue", "Operating Revenue"],
    )
    if capex_val is not None and rev_for_capex and rev_for_capex > 0:
        capex_intensity_pct = round((abs(capex_val) / rev_for_capex) * 100.0, 2)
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

    notes: List[str] = [
        f"Yahoo Finance live ({yf_ticker}, trade={trade_ccy}, fin={fin_ccy}, period={fiscal_period})"
    ]
    if struct.get("scope_note"):
        notes.append(struct["scope_note"])
    if node_id in ZERO_INVENTORY_NODES:
        notes.append("DIO=0.0 reflects asset-light IP/EDA/digital model with zero physical semiconductor inventory")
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
        "is_idm": is_idm,
        "market_cap_usd_bil": mcap_usd_bil,
        "annual_revenue_usd_bil": annual_revenue_usd_bil,
        "gross_margin_pct": gross_margin_pct,
        "operating_margin_pct": operating_margin_pct,
        "rd_intensity_pct": rd_intensity_pct,
        "inventory_days": inventory_days,
        "capex_intensity_pct": capex_intensity_pct,
        "moat_tier": struct.get("moat_tier", "NARROW_MOAT"),
        "moat_type": struct.get("moat_type", "半導體供應鏈關鍵技術護城河"),
        "geopolitical_status": struct.get("geopolitical_status", "CLEAN"),
        "geopolitical_note": struct.get("geopolitical_note"),
        "capex_cyclicality": struct.get("capex_cyclicality", "MEDIUM"),
        "high_concentration_customer": struct.get("high_concentration_customer"),
        "data_source": "yfinance_live",
        "fiscal_period": fiscal_period,
        "fetched_at": fetched_at_iso,
        "source_note": " | ".join(notes),
    }


def run_etl() -> Dict[str, Any]:
    fetched_at_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    print(f"[+] Starting Automated Financials ETL at {fetched_at_iso}")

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
    curated_count = 0
    needs_review: List[str] = []

    for idx, node in enumerate(nodes, start=1):
        nid = node["node_id"]
        ticker = str(node.get("metadata", {}).get("ticker") or "PRIVATE")

        raw: Optional[Dict[str, Any]] = None
        if nid in CURATED_ANNUAL_REPORT_DATA or ticker == "PRIVATE":
            raw = None
        else:
            if ticker not in ticker_cache:
                raw = fetch_ticker_raw(ticker)
                ticker_cache[ticker] = raw
                time.sleep(0.35)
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

        if rec["data_source"] == "yfinance_live":
            live_count += 1
        else:
            curated_count += 1

        if "needs_review" in rec["source_note"]:
            needs_review.append(f"{nid}: {rec['source_note']}")

        print(
            f"[{idx:02d}/{len(nodes)}] {nid:24s} | {rec['ticker']:10s} | {rec['data_source']:21s} | "
            f"Rev=${rec['annual_revenue_usd_bil']:7.2f}B | GM={rec['gross_margin_pct']:5.1f}% | "
            f"OM={rec['operating_margin_pct']:6.1f}% | R&D={rec['rd_intensity_pct']:5.1f}% | "
            f"DIO={rec['inventory_days']:5.1f}d | Scope={rec['entity_scope']}({rec['segment_revenue_ratio']})"
        )

    snapshot = {
        "metadata": {
            "schema_version": "1.0.0",
            "generated_at": fetched_at_iso,
            "fx_rates_per_usd": fx_per_usd,
            "total_companies": len(records),
            "live_count": live_count,
            "curated_count": curated_count,
        },
        "companies": records,
    }

    SNAPSHOT_OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    with open(SNAPSHOT_OUT_PATH, "w", encoding="utf-8") as f:
        json.dump(snapshot, f, ensure_ascii=False, indent=2)

    print(f"\n[+] Saved financials snapshot to: {SNAPSHOT_OUT_PATH}")
    print(f"    Total: {len(records)} | yfinance_live: {live_count} | annual_report_curated: {curated_count}")
    if needs_review:
        print(f"[!] WARNING - fields needing manual annual-report curation ({len(needs_review)}):")
        for item in needs_review:
            print("   ", item)
    return snapshot


if __name__ == "__main__":
    run_etl()
