"""
test_check_rhyme.py — 押韵 AST 求解测试

覆盖 _check_rhyme 递归算法：
  - SAME_CATEGORY: 同韵部检测
  - RELATION: 邻韵等关系检测
  - OR: 任一分支通过
  - AND: 全部通过
  - 边界: 空节点、占位符
"""

import pytest


# ============================================================================
# SAME_CATEGORY
# ============================================================================

class TestCheckSameCategory:

    def test_same_rhyme_pass(self, mini_checker):
        """东、风同属一东 → 通过"""
        chars = list("东风")
        errors = mini_checker._check_same_category(chars, [0, 1], mini_checker.rhyme_books["Pingshuiyun"])
        assert len(errors) == 0

    def test_different_rhyme_fail(self, mini_checker):
        """东(一东) vs 月(六月) → 出韵"""
        chars = list("东月")
        errors = mini_checker._check_same_category(chars, [0, 1], mini_checker.rhyme_books["Pingshuiyun"])
        assert len(errors) > 0
        assert errors[0].error_type == "Rhyme"

    def test_placeholder_skipped(self, mini_checker):
        """□ 跳过 → 不影响判断"""
        chars = ["东", "□", "风"]
        errors = mini_checker._check_same_category(chars, [0, 1, 2], mini_checker.rhyme_books["Pingshuiyun"])
        assert len(errors) == 0

    def test_all_placeholder(self, mini_checker):
        """全部 □ → 0 错误"""
        chars = ["□", "□"]
        errors = mini_checker._check_same_category(chars, [0, 1], mini_checker.rhyme_books["Pingshuiyun"])
        assert len(errors) == 0

    def test_single_position(self, mini_checker):
        """单个位置 → 无需比较 → 0 错误"""
        chars = list("东")
        errors = mini_checker._check_same_category(chars, [0], mini_checker.rhyme_books["Pingshuiyun"])
        assert len(errors) == 0

    def test_char_no_rhyme(self, mini_checker):
        """锺无韵部 → 报错"""
        chars = list("锺")
        errors = mini_checker._check_same_category(chars, [0], mini_checker.rhyme_books["Pingshuiyun"])
        assert len(errors) == 1
        assert "无韵部" in errors[0].message

    def test_neighbor_rhymes_fail(self, mini_checker):
        """东(一东) vs 冬(二冬) → 不同韵部 → 出韵"""
        chars = list("东冬")
        errors = mini_checker._check_same_category(chars, [0, 1], mini_checker.rhyme_books["Pingshuiyun"])
        assert len(errors) > 0

    def test_cilinzhengyun_broader_category(self, mini_checker):
        """词林正韵更宽：东、冬都在第1部_平 → 通过"""
        chars = list("东冬")
        errors = mini_checker._check_same_category(chars, [0, 1], mini_checker.rhyme_books["Cilinzhengyun"])
        assert len(errors) == 0


# ============================================================================
# RELATION
# ============================================================================

class TestCheckRelation:

    def test_neighbor_pass(self, mini_checker):
        """一东 neighbor 二冬 → 通过"""
        chars = list("东冬")
        errors = mini_checker._check_relation(chars, 0, 1, "neighbor", mini_checker.rhyme_books["Pingshuiyun"])
        assert len(errors) == 0

    def test_neighbor_fail(self, mini_checker):
        """一东 vs 八庚 → 无 neighbor 关系 → 报错"""
        chars = list("东平")
        errors = mini_checker._check_relation(chars, 0, 1, "neighbor", mini_checker.rhyme_books["Pingshuiyun"])
        assert len(errors) > 0

    def test_placeholder_skipped(self, mini_checker):
        """占位符 → 跳过"""
        chars = ["□", "冬"]
        errors = mini_checker._check_relation(chars, 0, 1, "neighbor", mini_checker.rhyme_books["Pingshuiyun"])
        assert len(errors) == 0

    def test_position_out_of_range(self, mini_checker):
        """位置越界 → 跳过"""
        chars = list("东")
        errors = mini_checker._check_relation(chars, 0, 5, "neighbor", mini_checker.rhyme_books["Pingshuiyun"])
        assert len(errors) == 0


# ============================================================================
# _check_rhyme AST 递归
# ============================================================================

class TestCheckRhymeAST:

    def test_same_category_node(self, mini_checker):
        rule = {"type": "SAME_CATEGORY", "positions": [0, 1]}
        chars = list("东风")
        errors = mini_checker._check_rhyme(chars, rule, mini_checker.rhyme_books["Pingshuiyun"])
        assert len(errors) == 0

    def test_or_first_branch_pass(self, mini_checker):
        """OR: 第一个分支通过 → 0 错误"""
        rule = {
            "type": "OR",
            "rules": [
                {"type": "SAME_CATEGORY", "positions": [0, 1]},  # 东,风 同韵
                {"type": "SAME_CATEGORY", "positions": [0, 1]},
            ],
        }
        chars = list("东风")
        errors = mini_checker._check_rhyme(chars, rule, mini_checker.rhyme_books["Pingshuiyun"])
        assert len(errors) == 0

    def test_or_second_branch_pass(self, mini_checker):
        """OR: 只有第二个分支通过"""
        rule = {
            "type": "OR",
            "rules": [
                {"type": "SAME_CATEGORY", "positions": [0, 1]},  # 东 vs 月 → 失败
                {"type": "SAME_CATEGORY", "positions": [0]},     # 只有东 → 成功
            ],
        }
        chars = list("东月")
        errors = mini_checker._check_rhyme(chars, rule, mini_checker.rhyme_books["Pingshuiyun"])
        assert len(errors) == 0

    def test_or_all_fail(self, mini_checker):
        """OR: 全部失败 → 取最少错误"""
        rule = {
            "type": "OR",
            "rules": [
                {"type": "SAME_CATEGORY", "positions": [0, 1]},  # 失败
                {"type": "SAME_CATEGORY", "positions": [0, 1]},  # 失败
            ],
        }
        chars = list("东月")
        errors = mini_checker._check_rhyme(chars, rule, mini_checker.rhyme_books["Pingshuiyun"])
        assert len(errors) > 0

    def test_and_all_pass(self, mini_checker):
        """AND: 全部通过"""
        rule = {
            "type": "AND",
            "rules": [
                {"type": "SAME_CATEGORY", "positions": [0, 1]},
                {"type": "RELATION", "pos1": 0, "pos2": 2, "relation": "neighbor"},
            ],
        }
        chars = list("东风冬")
        errors = mini_checker._check_rhyme(chars, rule, mini_checker.rhyme_books["Pingshuiyun"])
        assert len(errors) == 0

    def test_and_one_fails(self, mini_checker):
        """AND: 一个分支失败 → 收集错误"""
        rule = {
            "type": "AND",
            "rules": [
                {"type": "SAME_CATEGORY", "positions": [0, 1]},     # 东,月 失败
                {"type": "SAME_CATEGORY", "positions": [0]},        # 通过
            ],
        }
        chars = list("东月")
        errors = mini_checker._check_rhyme(chars, rule, mini_checker.rhyme_books["Pingshuiyun"])
        assert len(errors) > 0

    def test_empty_node(self, mini_checker):
        """空节点 → 0 错误"""
        errors = mini_checker._check_rhyme(list("东"), {}, mini_checker.rhyme_books["Pingshuiyun"])
        assert len(errors) == 0

    def test_no_type_node(self, mini_checker):
        """无 type 字段 → 0 错误"""
        errors = mini_checker._check_rhyme(list("东"), {"foo": "bar"}, mini_checker.rhyme_books["Pingshuiyun"])
        assert len(errors) == 0


# ============================================================================
# get_rhyme_positions
# ============================================================================

class TestGetRhymePositions:
    """测试辅助函数 get_rhyme_positions"""

    def test_same_category(self):
        from checker import get_rhyme_positions
        rule = {"type": "SAME_CATEGORY", "positions": [6, 13, 27]}
        assert get_rhyme_positions(rule) == {6, 13, 27}

    def test_or_union(self):
        from checker import get_rhyme_positions
        rule = {
            "type": "OR",
            "rules": [
                {"type": "SAME_CATEGORY", "positions": [6, 13]},
                {"type": "SAME_CATEGORY", "positions": [0, 6, 13]},
            ],
        }
        assert get_rhyme_positions(rule) == {0, 6, 13}

    def test_relation_excluded(self):
        from checker import get_rhyme_positions
        rule = {"type": "RELATION", "pos1": 0, "pos2": 6, "relation": "neighbor"}
        assert get_rhyme_positions(rule) == set()

    def test_empty(self):
        from checker import get_rhyme_positions
        assert get_rhyme_positions({}) == set()
