"""
test_check_auto.py — check_auto 端到端集成测试

使用 poems_with_metadata.json 中的真实诗词作为基线，
验证 checker 的检测结果与预计算结果一致。
"""

import re
import pytest
from conftest import ZERO_ERROR_POEM_IDS


PLACEHOLDER = "\u25a1"  # □


def _extract_chars(text: str) -> str:
    """从诗词正文提取汉字（与 checker 内部逻辑一致）"""
    return "".join(c for c in text if "\u4e00" <= c <= "\u9fff" or c == PLACEHOLDER)


# ============================================================================
# 诗 (Shi) — 零错误基线测试
# ============================================================================

class TestShiZeroError:
    """验证已知零错误诗的检测结果"""

    @pytest.mark.parametrize("rule_prefix,poem_id", list(ZERO_ERROR_POEM_IDS["Shi"].items()))
    def test_zero_error_shi(self, real_checker, poems_db, rule_prefix, poem_id):
        poem = poems_db[poem_id]
        result = real_checker.check_auto(
            poem["content"],
            "Shi",
            "Pingshuiyun",
        )
        assert result.closest_rule is not None, f"[{poem['title']}] 未匹配到规则"
        assert result.closest_rule.name == poem["closest_rule"], (
            f"[{poem['title']}] 规则不匹配: "
            f"期望 {poem['closest_rule']}, 实际 {result.closest_rule.name}"
        )
        assert len(result.errors) == poem["error_count"], (
            f"[{poem['title']}] 错误数不匹配: "
            f"期望 {poem['error_count']}, 实际 {len(result.errors)}"
        )

    @pytest.mark.parametrize("rule_prefix,poem_id", list(ZERO_ERROR_POEM_IDS["Shi"].items()))
    def test_rhyme_positions_match(self, real_checker, poems_db, rule_prefix, poem_id):
        """验证押韵位置与基线一致"""
        poem = poems_db[poem_id]
        result = real_checker.check_auto(poem["content"], "Shi", "Pingshuiyun")
        if poem.get("rhyme_positions"):
            assert sorted(result.rhyme_positions) == sorted(poem["rhyme_positions"]), (
                f"[{poem['title']}] 韵位不匹配"
            )

    @pytest.mark.parametrize("rule_prefix,poem_id", list(ZERO_ERROR_POEM_IDS["Shi"].items()))
    def test_rhyme_chars_match(self, real_checker, poems_db, rule_prefix, poem_id):
        """验证押韵字与基线一致"""
        poem = poems_db[poem_id]
        result = real_checker.check_auto(poem["content"], "Shi", "Pingshuiyun")
        if poem.get("rhyme_chars"):
            assert result.rhyme_chars == poem["rhyme_chars"], (
                f"[{poem['title']}] 韵字不匹配: "
                f"期望 {poem['rhyme_chars']}, 实际 {result.rhyme_chars}"
            )


# ============================================================================
# 词 (Ci) — 零错误基线测试
# ============================================================================

class TestCiZeroError:
    """验证已知零错误词的检测结果"""

    @pytest.mark.parametrize("rule_prefix,poem_id", list(ZERO_ERROR_POEM_IDS["Ci"].items()))
    def test_zero_error_ci(self, real_checker, poems_db, rule_prefix, poem_id):
        poem = poems_db[poem_id]
        result = real_checker.check_auto(
            poem["content"],
            "Ci",
            "Cilinzhengyun",
        )
        assert result.closest_rule is not None, f"[{poem['title']}] 未匹配到规则"
        assert result.closest_rule.name == poem["closest_rule"], (
            f"[{poem['title']}] 规则不匹配: "
            f"期望 {poem['closest_rule']}, 实际 {result.closest_rule.name}"
        )
        assert len(result.errors) == poem["error_count"], (
            f"[{poem['title']}] 错误数不匹配: "
            f"期望 {poem['error_count']}, 实际 {len(result.errors)}"
        )


# ============================================================================
# 批量回归测试（从 poems_with_metadata.json 采样）
# ============================================================================

class TestBatchRegression:
    """从 3081 首诗词中采样验证"""

    # PR feat/add-date 引入韵书声调推断后的已知行为变化：
    # 花/奄/浑等多音字从 A(模糊) 变为确定声调，影响变体选择和错误计数
    # 200157: 七律仄起 vs 七律仄起首句入韵（两者均 0 错误，选择了不同最优规则）
    KNOWN_CHANGES_SHI = {"121028", "200157", "8990162"}
    KNOWN_CHANGES_CI = {"8925454", "8935109"}

    @pytest.mark.slow
    def test_shi_batch(self, real_checker, poems_db):
        """遍历所有诗，验证 error_count 和 closest_rule 一致"""
        mismatches = []
        shi_poems = {k: v for k, v in poems_db.items() if v["type"] == "诗"}
        for poem_id, poem in shi_poems.items():
            if poem_id in self.KNOWN_CHANGES_SHI:
                continue
            result = real_checker.check_auto(poem["content"], "Shi", "Pingshuiyun")
            if result.closest_rule is None:
                if poem.get("closest_rule"):
                    mismatches.append((poem_id, poem["title"], "no rule matched"))
                continue
            if result.closest_rule.name != poem["closest_rule"]:
                mismatches.append((poem_id, poem["title"],
                    f"rule: {poem['closest_rule']} → {result.closest_rule.name}"))
            elif len(result.errors) != poem["error_count"]:
                mismatches.append((poem_id, poem["title"],
                    f"errors: {poem['error_count']} → {len(result.errors)}"))
        if mismatches:
            detail = "\n".join(f"  {m[0]} {m[1]}: {m[2]}" for m in mismatches[:20])
            pytest.fail(f"{len(mismatches)} 首诗不匹配:\n{detail}")

    @pytest.mark.slow
    def test_ci_batch(self, real_checker, poems_db):
        """遍历所有词，验证 error_count 和 closest_rule 一致"""
        mismatches = []
        ci_poems = {k: v for k, v in poems_db.items() if v["type"] == "词"}
        for poem_id, poem in ci_poems.items():
            if poem_id in self.KNOWN_CHANGES_CI:
                continue
            result = real_checker.check_auto(poem["content"], "Ci", "Cilinzhengyun")
            if result.closest_rule is None:
                if poem.get("closest_rule"):
                    mismatches.append((poem_id, poem["title"], "no rule matched"))
                continue
            if result.closest_rule.name != poem["closest_rule"]:
                mismatches.append((poem_id, poem["title"],
                    f"rule: {poem['closest_rule']} → {result.closest_rule.name}"))
            elif len(result.errors) != poem["error_count"]:
                mismatches.append((poem_id, poem["title"],
                    f"errors: {poem['error_count']} → {len(result.errors)}"))
        if mismatches:
            detail = "\n".join(f"  {m[0]} {m[1]}: {m[2]}" for m in mismatches[:20])
            pytest.fail(f"{len(mismatches)} 首词不匹配:\n{detail}")


# ============================================================================
# 错误路径测试
# ============================================================================

class TestCheckAutoErrorPaths:

    def test_unknown_genre(self, real_checker):
        result = real_checker.check_auto("白日依山尽", "Fu", "Pingshuiyun")
        assert not result.is_valid
        assert any("未知的体裁" in e.message for e in result.errors)

    def test_unknown_book(self, real_checker):
        # 需要用合法字数（20字=五绝）才能通过字数检查，到达韵书验证
        result = real_checker.check_auto("白日依山尽黄河入海流欲穷千里目更上一层楼", "Shi", "FakeBook")
        assert not result.is_valid
        assert any("未找到韵书" in e.message for e in result.errors)

    def test_wrong_char_count(self, real_checker):
        """3 个字 → 无规则匹配"""
        result = real_checker.check_auto("白日依", "Shi", "Pingshuiyun")
        assert not result.is_valid
        assert any("字数不匹配" in e.message for e in result.errors)

    def test_explicit_rule_name_exact(self, real_checker, poems_db):
        """精确指定 rule_name"""
        poem = poems_db["01044"]
        result = real_checker.check_auto(
            poem["content"], "Shi", "Pingshuiyun",
            rule_name="七绝仄起首句入韵",
        )
        assert result.closest_rule.name == "七绝仄起首句入韵"

    def test_explicit_rule_name_prefix(self, real_checker, poems_db):
        """前缀匹配 rule_name"""
        poem = poems_db["01044"]
        result = real_checker.check_auto(
            poem["content"], "Shi", "Pingshuiyun",
            rule_name="七绝",
        )
        assert result.closest_rule is not None
        assert result.closest_rule.name.startswith("七绝")


# ============================================================================
# 中华通韵测试
# ============================================================================

class TestCheckAutoZhonghuaTongyun:
    """中华通韵作为韵书时的行为"""

    def test_zt_does_not_crash(self, real_checker, poems_db):
        """中华通韵不应崩溃（即使覆盖率低）"""
        poem = poems_db["01044"]  # 钱江
        result = real_checker.check_auto(
            poem["content"], "Shi", "Zhonghua_Tongyun",
        )
        # 韵书存在则有结果，不存在则报错——两种都不崩溃
        assert result is not None

    def test_zt_relaxes_tone_checking(self, real_checker, poems_db):
        """中华通韵覆盖率低 → tone 错误应 <= 平水韵"""
        poem = poems_db["01044"]
        result_psy = real_checker.check_auto(poem["content"], "Shi", "Pingshuiyun")
        result_zt = real_checker.check_auto(poem["content"], "Shi", "Zhonghua_Tongyun")
        if result_zt.closest_rule:
            tone_errors_psy = sum(1 for e in result_psy.errors if e.error_type == "Tone")
            tone_errors_zt = sum(1 for e in result_zt.errors if e.error_type == "Tone")
            # 中华通韵因覆盖率低返回更多 A → tone 错误应更少或相当
            assert tone_errors_zt <= tone_errors_psy, (
                f"中华通韵 tone 错误 ({tone_errors_zt}) > 平水韵 ({tone_errors_psy})"
            )


# ============================================================================
# 显示分段测试
# ============================================================================

class TestDisplaySegments:

    def test_shi_segments(self, real_checker, poems_db):
        """诗按联分段"""
        poem = poems_db["01044"]  # 七绝 28 字
        result = real_checker.check_auto(poem["content"], "Shi", "Pingshuiyun")
        # 七绝 = 4 句 = 2 联 → 2 段
        assert len(result.display_segments) == 2
        assert sum(len(s.text_chars) for s in result.display_segments) == 28

    def test_ci_segments(self, real_checker, poems_db):
        """词按韵分段"""
        poem = poems_db["30518"]  # 卜算子
        result = real_checker.check_auto(poem["content"], "Ci", "Cilinzhengyun")
        assert len(result.display_segments) > 0
        total_chars = sum(len(s.text_chars) for s in result.display_segments)
        assert total_chars == result.closest_rule.char_count
