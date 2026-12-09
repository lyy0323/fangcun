"""
test_check_tone.py — 平仄校验逻辑测试

覆盖 _check_tone 和 _check_segment_match 方法：
  - 简单 pattern（flat dict）
  - 变体 pattern（nested list）
  - 占位符处理
  - rhyme_book_name 参数传递
"""

import pytest
from checker import ErrorDetail


# ============================================================================
# 辅助
# ============================================================================

def _p(comment=None):
    return {"tone": "P", "comment": comment}

def _z(comment=None):
    return {"tone": "Z", "comment": comment}

def _a(comment=None):
    return {"tone": "A", "comment": comment}


# ============================================================================
# _check_segment_match 单元测试
# ============================================================================

class TestCheckSegmentMatch:

    def test_all_match(self, mini_checker):
        """全匹配 → 0 错误"""
        chars = ["东", "月"]
        pattern = [_p(), _z()]
        errors = mini_checker._check_segment_match(chars, pattern, 0)
        assert len(errors) == 0

    def test_tone_mismatch(self, mini_checker):
        """东(P) 在仄位 → 1 错误"""
        chars = ["东", "月"]
        pattern = [_z(), _z()]
        errors = mini_checker._check_segment_match(chars, pattern, 0)
        assert len(errors) == 1
        assert errors[0].position == 0
        assert errors[0].error_type == "Tone"

    def test_A_in_pattern_passes(self, mini_checker):
        """A 位任何字通过"""
        chars = ["东"]
        pattern = [_a()]
        errors = mini_checker._check_segment_match(chars, pattern, 0)
        assert len(errors) == 0

    def test_ambiguous_char_passes(self, mini_checker):
        """中(A) 在平位/仄位都通过"""
        chars = ["中"]
        for pat in [_p(), _z()]:
            errors = mini_checker._check_segment_match(chars, [pat], 0)
            assert len(errors) == 0

    def test_placeholder_skipped(self, mini_checker):
        """占位符 □ 跳过"""
        chars = ["□"]
        pattern = [_p()]
        errors = mini_checker._check_segment_match(chars, pattern, 0)
        assert len(errors) == 0

    def test_base_index_offset(self, mini_checker):
        """base_index 正确偏移 position"""
        chars = ["东"]
        pattern = [_z()]
        errors = mini_checker._check_segment_match(chars, pattern, 10)
        assert errors[0].position == 10

    def test_with_rhyme_book_name(self, mini_checker):
        """rhyme_book_name 传递到 _get_char_tones"""
        # 白：全局 tones=["入"]→Z，但中华通韵 tone_type=P
        chars = ["白"]
        pattern = [_p()]
        # 不指定韵书：白是仄声 → 报错
        errors_no_book = mini_checker._check_segment_match(chars, pattern, 0)
        assert len(errors_no_book) == 1
        # 指定中华通韵：白是平声 → 通过
        errors_zt = mini_checker._check_segment_match(chars, pattern, 0, "Zhonghua_Tongyun")
        assert len(errors_zt) == 0


# ============================================================================
# _check_tone 单元测试
# ============================================================================

class TestCheckToneSimple:
    """简单 pattern（全 flat dict，无变体）"""

    def test_all_match(self, mini_checker):
        chars = ["东", "月", "风", "梦"]
        pattern = [_p(), _z(), _p(), _z()]
        errors, flat_rule = mini_checker._check_tone(chars, pattern)
        assert len(errors) == 0
        assert len(flat_rule) == 4

    def test_one_mismatch(self, mini_checker):
        chars = ["东", "东"]
        pattern = [_p(), _z()]
        errors, flat_rule = mini_checker._check_tone(chars, pattern)
        assert len(errors) == 1
        assert errors[0].position == 1

    def test_flat_rule_length_equals_chars(self, mini_checker):
        chars = ["东", "月", "风"]
        pattern = [_p(), _z(), _a()]
        _, flat_rule = mini_checker._check_tone(chars, pattern)
        assert len(flat_rule) == len(chars)

    def test_placeholder_no_error(self, mini_checker):
        chars = ["□", "□"]
        pattern = [_p(), _z()]
        errors, _ = mini_checker._check_tone(chars, pattern)
        assert len(errors) == 0


class TestCheckToneVariants:
    """变体 pattern（nested list）"""

    def test_first_variant_matches(self, mini_checker):
        """第一个变体匹配 → 0 错误"""
        chars = ["东", "月"]
        # 变体块：[[P,Z], [Z,P]]
        pattern = [[
            [_p(), _z()],
            [_z(), _p()],
        ]]
        errors, flat_rule = mini_checker._check_tone(chars, pattern)
        assert len(errors) == 0
        assert len(flat_rule) == 2

    def test_second_variant_matches(self, mini_checker):
        """第一个变体不匹配，第二个匹配"""
        chars = ["月", "东"]
        pattern = [[
            [_p(), _z()],  # 不匹配
            [_z(), _p()],  # 匹配
        ]]
        errors, flat_rule = mini_checker._check_tone(chars, pattern)
        assert len(errors) == 0

    def test_no_variant_matches(self, mini_checker):
        """所有变体都不匹配 → 取最少错误"""
        chars = ["东", "东"]
        pattern = [[
            [_z(), _z()],  # 1 error (pos 0)
            [_z(), _p()],  # 1 error (pos 0)
        ]]
        errors, flat_rule = mini_checker._check_tone(chars, pattern)
        assert len(errors) == 1

    def test_mixed_flat_and_variant(self, mini_checker):
        """混合 flat dict + 变体块"""
        chars = ["东", "月", "东"]
        pattern = [
            _p(),
            [[_z()], [_p()]],  # 变体
            _p(),
        ]
        errors, flat_rule = mini_checker._check_tone(chars, pattern)
        assert len(errors) == 0
        assert len(flat_rule) == 3


class TestCheckToneWithRhymeBook:
    """验证 rhyme_book_name 在 _check_tone 中正确传递"""

    def test_bai_passes_as_ping_with_zt(self, mini_checker):
        """白在中华通韵是平声，在平声位通过"""
        chars = ["白"]
        pattern = [_p()]
        errors, _ = mini_checker._check_tone(chars, pattern, "Zhonghua_Tongyun")
        assert len(errors) == 0

    def test_bai_fails_as_ping_without_book(self, mini_checker):
        """白在全局是入声(仄)，在平声位报错"""
        chars = ["白"]
        pattern = [_p()]
        errors, _ = mini_checker._check_tone(chars, pattern)
        assert len(errors) == 1

    def test_char_not_in_zt_skips(self, mini_checker):
        """风无中华通韵条目 → 返回 A → 不报错"""
        chars = ["风"]
        pattern = [_z()]
        errors, _ = mini_checker._check_tone(chars, pattern, "Zhonghua_Tongyun")
        assert len(errors) == 0  # 因为 _get_char_tones 返回 {'A'}
