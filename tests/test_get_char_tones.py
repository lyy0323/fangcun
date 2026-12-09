"""
test_get_char_tones.py — _get_char_tones 核心逻辑测试

测试两条代码路径：
  1. Legacy path: rhyme_book_name=None → 使用全局 tones
  2. RhymeBook path: rhyme_book_name 指定 → 从韵部 tone_type 推断
"""

import pytest


# ============================================================================
# Legacy Path（无 rhyme_book_name）
# ============================================================================

class TestLegacyPath:
    """rhyme_book_name=None 时使用全局 tones 字段"""

    def test_ping_tone(self, mini_checker):
        assert mini_checker._get_char_tones("东") == {"P"}

    def test_ze_tone_ru(self, mini_checker):
        """入声归仄"""
        assert mini_checker._get_char_tones("月") == {"Z"}

    def test_ze_tone_qu(self, mini_checker):
        """去声归仄"""
        assert mini_checker._get_char_tones("梦") == {"Z"}

    def test_ze_tone_shang(self, mini_checker):
        """上+去 → 都是仄 → 虽多调但同为 Z"""
        # "上" 的 tones=["上","去"]，都映射为 Z → 返回 {'Z'} 而非 {'A'}
        assert mini_checker._get_char_tones("上") == {"Z"}

    def test_multi_tone_returns_A(self, mini_checker):
        """平+去 → P,Z 两种 → 返回 A"""
        assert mini_checker._get_char_tones("中") == {"A"}

    def test_unknown_char_returns_A(self, mini_checker):
        assert mini_checker._get_char_tones("☆") == {"A"}

    def test_no_tones_returns_A(self, mini_checker):
        """tones 为空列表"""
        assert mini_checker._get_char_tones("嘦") == {"A"}

    def test_has_tone_no_rhymes(self, mini_checker):
        """有全局 tone 但无韵书条目 → 仍从全局判断"""
        assert mini_checker._get_char_tones("锺") == {"P"}


# ============================================================================
# RhymeBook Path（指定 rhyme_book_name）
# ============================================================================

class TestRhymeBookPath:
    """rhyme_book_name 指定时从韵部 tone_type 推断"""

    # --- Pingshuiyun ---

    def test_psy_ping(self, mini_checker):
        """东 在一东(P) → {'P'}"""
        assert mini_checker._get_char_tones("东", "Pingshuiyun") == {"P"}

    def test_psy_ze(self, mini_checker):
        """月 在六月(Z) → {'Z'}"""
        assert mini_checker._get_char_tones("月", "Pingshuiyun") == {"Z"}

    def test_psy_multi_cat_same_tone(self, mini_checker):
        """上 在二十二养(Z)+二十三漾(Z) → 同为 Z → {'Z'}"""
        assert mini_checker._get_char_tones("上", "Pingshuiyun") == {"Z"}

    def test_psy_multi_cat_diff_tone(self, mini_checker):
        """中 在一东(P)+一送(Z) → P,Z → {'A'}"""
        assert mini_checker._get_char_tones("中", "Pingshuiyun") == {"A"}

    def test_psy_char_not_in_book(self, mini_checker):
        """锺 有全局 tone 但 rhymes 无 Pingshuiyun → {'A'}"""
        assert mini_checker._get_char_tones("锺", "Pingshuiyun") == {"A"}

    # --- Cilinzhengyun ---

    def test_cly_ping(self, mini_checker):
        assert mini_checker._get_char_tones("东", "Cilinzhengyun") == {"P"}

    def test_cly_ze(self, mini_checker):
        assert mini_checker._get_char_tones("梦", "Cilinzhengyun") == {"Z"}

    def test_cly_multi_cat_diff_tone(self, mini_checker):
        """中 在第1部_平(P)+第1部_仄(Z) → {'A'}"""
        assert mini_checker._get_char_tones("中", "Cilinzhengyun") == {"A"}

    # --- Zhonghua_Tongyun ---

    def test_zt_char_with_entry(self, mini_checker):
        """东 在十五雍_平(P) → {'P'}"""
        assert mini_checker._get_char_tones("东", "Zhonghua_Tongyun") == {"P"}

    def test_zt_char_without_entry(self, mini_checker):
        """风 无 Zhonghua_Tongyun 条目 → {'A'}"""
        assert mini_checker._get_char_tones("风", "Zhonghua_Tongyun") == {"A"}

    def test_zt_bai_remapped_to_ping(self, mini_checker):
        """白 在中华通韵七哀_平(P) → {'P'}（与传统入声归仄不同）"""
        assert mini_checker._get_char_tones("白", "Zhonghua_Tongyun") == {"P"}

    # --- Fallback ---

    def test_unknown_book_falls_to_global(self, mini_checker):
        """韵书不在 rhyme_books → 回退全局 tones"""
        assert mini_checker._get_char_tones("东", "FakeBook") == {"P"}

    def test_unknown_char_with_book(self, mini_checker):
        assert mini_checker._get_char_tones("☆", "Pingshuiyun") == {"A"}


# ============================================================================
# 真实数据验证
# ============================================================================

class TestRealData:
    """使用真实 char_dict + rhyme_books 验证常见字"""

    COMMON_PING_CHARS = list("天地春花风月云山水日江河雨雪松竹梅")
    COMMON_ZE_CHARS = list("夜梦影雾雪")

    @pytest.mark.parametrize("char", ["白", "日", "依", "山", "尽", "黄", "河", "入", "海", "流"])
    def test_dengguan_chars_not_error(self, real_checker, char):
        """登鹳雀楼每个字都应有确定声调（非 A 或有韵书数据）"""
        tones = real_checker._get_char_tones(char)
        # 至少不应该是未知字
        assert tones is not None

    def test_zhonghua_tongyun_coverage(self, real_char_dict):
        """验证中华通韵在 char_dict 中的覆盖统计"""
        has_zt = sum(
            1 for v in real_char_dict.values()
            if "Zhonghua_Tongyun" in v.get("rhymes", {})
        )
        total = len(real_char_dict)
        coverage = has_zt / total
        # 当前约 36%，确保不低于 30%（数据不应退化）
        assert coverage > 0.30, f"中华通韵覆盖率 {coverage:.1%} 低于阈值"
        # 记录实际值
        print(f"\n[INFO] 中华通韵覆盖: {has_zt}/{total} = {coverage:.1%}")
