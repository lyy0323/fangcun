"""
test_backward_compat.py — 新旧代码路径回归测试

核心目标：确保 _get_char_tones(char, rhyme_book_name) 相对于
_get_char_tones(char) 不会产生 P↔Z 翻转（严重回归）。

允许的变化：P/Z → A（放松，因为韵书覆盖率不足或多韵部跨声调）
不允许的变化：P → Z 或 Z → P（声调翻转）
"""

import pytest


# ============================================================================
# 常用诗词字（~120 字）
# ============================================================================

COMMON_POETRY_CHARS = list(
    "天地春花风月云山水日光明暗夜梦影色空人心情思"
    "愁恨泪笑归来去行路远近高低深浅长短新旧古今"
    "东西南北江河湖海雪雨霜露松竹梅兰红绿白黑青"
    "黄金银铁石木火土龙凤鸟鱼马牛羊鹿声色香味酒"
    "茶书剑琴棋画诗词歌赋文章笔墨纸砚门窗楼阁桥"
    "船车舟帆灯烛镜钟鼓箫笛琵琶竽瑟筝锣钹磬篱"
)


# ============================================================================
# 核心回归：P↔Z 翻转检测
# ============================================================================

class TestNoToneFlip:
    """确保 rhyme_book_name 参数不会导致声调翻转"""

    @pytest.mark.parametrize("char", COMMON_POETRY_CHARS)
    def test_pingshuiyun_no_flip(self, real_checker, char):
        """Pingshuiyun: 不应出现 P↔Z 翻转"""
        old = real_checker._get_char_tones(char)
        new = real_checker._get_char_tones(char, "Pingshuiyun")
        _assert_no_flip(char, old, new, "Pingshuiyun")

    @pytest.mark.parametrize("char", COMMON_POETRY_CHARS)
    def test_cilinzhengyun_no_flip(self, real_checker, char):
        """Cilinzhengyun: 不应出现 P↔Z 翻转"""
        old = real_checker._get_char_tones(char)
        new = real_checker._get_char_tones(char, "Cilinzhengyun")
        _assert_no_flip(char, old, new, "Cilinzhengyun")


def _assert_no_flip(char, old, new, book):
    """断言不存在 P↔Z 翻转"""
    if "A" in old or "A" in new:
        return  # 其中有 A 的不算翻转
    if old == {"P"} and new == {"Z"}:
        pytest.fail(f"'{char}' P→Z flip with {book}")
    if old == {"Z"} and new == {"P"}:
        pytest.fail(f"'{char}' Z→P flip with {book}")


# ============================================================================
# 全量扫描
# ============================================================================

class TestFullSweep:

    @pytest.mark.slow
    def test_full_pingshuiyun_no_flip(self, real_checker, real_char_dict):
        """遍历全部 21000+ 字，检查无 P↔Z 翻转"""
        flips = []
        relaxations = 0
        for char in real_char_dict:
            old = real_checker._get_char_tones(char)
            new = real_checker._get_char_tones(char, "Pingshuiyun")
            if old == new:
                continue
            if "A" in old or "A" in new:
                relaxations += 1
                continue
            flips.append((char, old, new))
        print(f"\n[INFO] Pingshuiyun: {relaxations} relaxations, {len(flips)} flips")
        assert flips == [], f"Found {len(flips)} tone flips: {flips[:20]}"

    @pytest.mark.slow
    def test_full_cilinzhengyun_no_flip(self, real_checker, real_char_dict):
        """遍历全部字，检查词林正韵无翻转"""
        flips = []
        for char in real_char_dict:
            old = real_checker._get_char_tones(char)
            new = real_checker._get_char_tones(char, "Cilinzhengyun")
            if old == new:
                continue
            if "A" in old or "A" in new:
                continue
            flips.append((char, old, new))
        assert flips == [], f"Found {len(flips)} tone flips: {flips[:20]}"

    @pytest.mark.slow
    def test_coverage_gap_stats(self, real_checker, real_char_dict):
        """统计因韵书覆盖不足导致的放松（P/Z → A）"""
        gaps = {"Pingshuiyun": 0, "Cilinzhengyun": 0, "Zhonghua_Tongyun": 0}
        for char in real_char_dict:
            old = real_checker._get_char_tones(char)
            if "A" in old:
                continue  # 本来就是 A
            for book in gaps:
                new = real_checker._get_char_tones(char, book)
                if "A" in new and "A" not in old:
                    gaps[book] += 1
        total = len(real_char_dict)
        for book, count in gaps.items():
            print(f"\n[INFO] {book}: {count}/{total} chars relaxed to A ({count/total:.1%})")


# ============================================================================
# 端到端诗词回归
# ============================================================================

class TestPoemRegression:
    """用已知零错误诗词验证新旧路径结果一致"""

    POEMS = [
        ("01044", "Shi", "Pingshuiyun"),   # 七绝
        ("01046", "Shi", "Pingshuiyun"),   # 七绝
        ("01071", "Shi", "Pingshuiyun"),   # 七律
        ("01082", "Shi", "Pingshuiyun"),   # 七律
        ("30518", "Ci",  "Cilinzhengyun"), # 卜算子
        ("02092", "Ci",  "Cilinzhengyun"), # 浣溪沙
        ("02015", "Ci",  "Cilinzhengyun"), # 鹧鸪天
    ]

    @pytest.mark.parametrize("poem_id,genre,book", POEMS)
    def test_zero_error_preserved(self, real_checker, poems_db, poem_id, genre, book):
        """已知零错误诗词在新代码路径下仍然零错误"""
        poem = poems_db[poem_id]
        assert poem["error_count"] == 0, f"Baseline not zero: {poem_id}"
        result = real_checker.check_auto(poem["content"], genre, book)
        assert len(result.errors) == 0, (
            f"[{poem['title']}] 回归: 原本 0 错误, 现在 {len(result.errors)} 错误\n"
            + "\n".join(f"  {e.position}: {e.character} - {e.message}" for e in result.errors)
        )
