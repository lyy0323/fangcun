"""
共享测试 Fixtures — 格律校验器单元测试
"""

import json
import os
import sys
import pytest

# 确保项目根目录在 path 中
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

import config_loader
from config_loader import RhymeBook, RhymeCategory, RuleSet
from checker import PoetryChecker

# ============================================================================
# Session 级 Fixtures — 真实数据（加载一次）
# ============================================================================

@pytest.fixture(scope="session")
def real_char_dict():
    return config_loader.load_char_dict()

@pytest.fixture(scope="session")
def real_rhyme_books():
    return config_loader.load_rhyme_books()

@pytest.fixture(scope="session")
def real_rule_database():
    return config_loader.load_rule_database()

@pytest.fixture(scope="session")
def real_checker(real_char_dict, real_rhyme_books, real_rule_database):
    return PoetryChecker(real_char_dict, real_rhyme_books, real_rule_database)

@pytest.fixture(scope="session")
def poems_db():
    """加载 poems_with_metadata.json 作为测试基线"""
    path = os.path.join(ROOT, "poems_with_metadata.json")
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)

# ============================================================================
# Function 级 Fixtures — Mock 数据（快速单测）
# ============================================================================

@pytest.fixture
def mini_char_dict():
    """控制字典：覆盖各种声调和韵书组合"""
    return {
        "东": {"tones": ["平"], "rhymes": {
            "Pingshuiyun": ["一东"],
            "Cilinzhengyun": ["第1部_平"],
            "Zhonghua_Tongyun": ["十五雍_平"],
        }},
        "风": {"tones": ["平"], "rhymes": {
            "Pingshuiyun": ["一东"],
            "Cilinzhengyun": ["第1部_平"],
        }},
        "冬": {"tones": ["平"], "rhymes": {
            "Pingshuiyun": ["二冬"],
            "Cilinzhengyun": ["第1部_平"],
        }},
        "中": {"tones": ["平", "去"], "rhymes": {
            "Pingshuiyun": ["一东", "一送"],
            "Cilinzhengyun": ["第1部_平", "第1部_仄"],
        }},
        "上": {"tones": ["上", "去"], "rhymes": {
            "Pingshuiyun": ["二十二养", "二十三漾"],
            "Cilinzhengyun": ["第2部_仄"],
        }},
        "月": {"tones": ["入"], "rhymes": {
            "Pingshuiyun": ["六月"],
            "Cilinzhengyun": ["第18部_入"],
        }},
        "白": {"tones": ["入"], "rhymes": {
            "Pingshuiyun": ["十一陌"],
            "Cilinzhengyun": ["第17部_入"],
            "Zhonghua_Tongyun": ["七哀_平"],
        }},
        "平": {"tones": ["平"], "rhymes": {
            "Pingshuiyun": ["八庚"],
            "Cilinzhengyun": ["第11部_平"],
        }},
        "仄": {"tones": ["入"], "rhymes": {
            "Pingshuiyun": ["十三职"],
            "Cilinzhengyun": ["第17部_入"],
        }},
        "梦": {"tones": ["去"], "rhymes": {
            "Pingshuiyun": ["一送"],
            "Cilinzhengyun": ["第1部_仄"],
        }},
        # 有全局 tone 但无韵书条目
        "锺": {"tones": ["平"], "rhymes": {}},
        # 无 tones 字段
        "嘦": {"tones": [], "rhymes": {}},
    }


@pytest.fixture
def mini_rhyme_books():
    """最小韵书集合"""
    psy = RhymeBook(name="Pingshuiyun", categories={
        "一东": RhymeCategory(
            name="一东", tone_type="P",
            characters={"东", "风", "中", "同", "空"},
            relations={"neighbor": ["二冬"]},
        ),
        "二冬": RhymeCategory(
            name="二冬", tone_type="P",
            characters={"冬", "龙", "松"},
            relations={"neighbor": ["一东"]},
        ),
        "一送": RhymeCategory(
            name="一送", tone_type="Z",
            characters={"送", "梦", "中"},
            relations={},
        ),
        "八庚": RhymeCategory(
            name="八庚", tone_type="P",
            characters={"平", "明", "清"},
            relations={},
        ),
        "六月": RhymeCategory(
            name="六月", tone_type="Z",
            characters={"月"},
            relations={},
        ),
        "十一陌": RhymeCategory(
            name="十一陌", tone_type="Z",
            characters={"白"},
            relations={},
        ),
        "十三职": RhymeCategory(
            name="十三职", tone_type="Z",
            characters={"仄"},
            relations={},
        ),
        "二十二养": RhymeCategory(
            name="二十二养", tone_type="Z",
            characters={"上"},
            relations={},
        ),
        "二十三漾": RhymeCategory(
            name="二十三漾", tone_type="Z",
            characters={"上"},
            relations={},
        ),
    })

    cly = RhymeBook(name="Cilinzhengyun", categories={
        "第1部_平": RhymeCategory(
            name="第1部_平", tone_type="P",
            characters={"东", "风", "冬", "中"},
            relations={},
        ),
        "第1部_仄": RhymeCategory(
            name="第1部_仄", tone_type="Z",
            characters={"送", "梦", "中"},
            relations={},
        ),
        "第2部_仄": RhymeCategory(
            name="第2部_仄", tone_type="Z",
            characters={"上"},
            relations={},
        ),
    })

    zt = RhymeBook(name="Zhonghua_Tongyun", categories={
        "十五雍_平": RhymeCategory(
            name="十五雍_平", tone_type="P",
            characters={"东"},
            relations={},
        ),
        "七哀_平": RhymeCategory(
            name="七哀_平", tone_type="P",
            characters={"白"},
            relations={},
        ),
    })

    return {"Pingshuiyun": psy, "Cilinzhengyun": cly, "Zhonghua_Tongyun": zt}


@pytest.fixture
def mini_checker(mini_char_dict, mini_rhyme_books):
    """用 mock 数据构建的 checker（无规则，仅用于单元方法测试）"""
    empty_rules = {"Shi": {}, "Ci": {}}
    return PoetryChecker(mini_char_dict, mini_rhyme_books, empty_rules)


# ============================================================================
# 诗词测试用例常量
# ============================================================================

# 从 poems_with_metadata.json 精选的零错误诗词 ID
ZERO_ERROR_POEM_IDS = {
    "Shi": {
        "七绝仄起首句入韵": "01044",   # 钱江
        "七绝平起首句入韵": "01046",   # 歆烛（其二）
        "七绝仄起":       "01052",   # 题北入苏途
        "七律仄起":       "01071",   # 己亥春夜记梦
        "七律平起首句入韵": "01082",   # 夜宿凉城三首（其一）
        "五律平起":       "01089",   # 灯秋
        "五律仄起":       "01075",   # 过音像城
        "五绝仄起":       "01158",   # 大雪夜见
        "五绝仄起首句入韵": "01061",   # 咏桂
    },
    "Ci": {
        "卜算子_钦谱_格一":  "30518",   # 卜算子
        "浣溪沙_钦谱_格一":  "02092",   # 浣溪沙·初见
        "鹧鸪天_钦谱_格一":  "02015",   # 鹧鸪天·中秋
        "水调歌头_钦谱_格一": "02148",   # 水调歌头
    },
}
