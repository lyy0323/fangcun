# 格律检测算法 v1.4 更新说明

> 内部文档 · 2026-04-07

## 概述

v1.4 的核心算法变更是将**中华通韵（Zhonghua_Tongyun）**作为第三套韵书接入格律检测引擎。与数据层面的简单添加不同，这要求检测算法从「基于全局声调」重构为「基于韵书声调」，因为中华通韵对部分汉字的平仄归类与传统韵书不同。

---

## 1. 问题背景：入声字的平仄分歧

传统韵书（平水韵、词林正韵）继承中古音系，入声字一律归仄。中华通韵依据普通话语音系统，将入声字按实际声调重新归类。例如：

| 字 | 全局声调 | 平水韵 | 中华通韵 |
|----|---------|--------|---------|
| 白 | 入声 | 十一陌 → **仄(Z)** | 七哀_平 → **平(P)** |
| 国 | 入声 | 一屋 → **仄(Z)** | 二波_平 → **平(P)** |

旧算法直接读取 `char_dict.json` 中的全局 `tones` 字段推断平仄，与韵书选择无关。这意味着即使用户选择了中华通韵，入声字仍被判为仄声，产生误报。

---

## 2. 算法重构：韵书感知的声调推断

### 2.1 `_get_char_tones` 方法改造

**改造前**（单路径）：
```
字 → char_dict.tones → ["入"] → 映射为 Z
```

**改造后**（双路径）：
```
                            ┌─ 有韵书 ─→ 查 rhymes[book] ─→ 取 category.tone_type
字 → char_dict ─┤
                            └─ 无韵书 ─→ 读全局 tones ─→ 平/阴平/阳平→P，其余→Z
```

核心逻辑：

```python
def _get_char_tones(self, char: str, rhyme_book_name: str = None) -> Set[str]:
    data = self.char_dict.get(char)
    if not data:
        return {'A'}  # 未收录字

    # === 新路径：韵书感知 ===
    if rhyme_book_name and rhyme_book_name in self.rhyme_books:
        rhymes = data.get('rhymes', {}).get(rhyme_book_name, [])
        if not rhymes:
            return {'A'}  # 该韵书未收录此字

        book = self.rhyme_books[rhyme_book_name]
        mapped_tones = set()
        for cat_name in rhymes:
            cat = book.categories.get(cat_name)
            if cat:
                mapped_tones.add(cat.tone_type)  # 直接取韵部的 tone_type

        if len(mapped_tones) == 0: return {'A'}
        if len(mapped_tones) > 1: return {'A'}  # 多音字
        return mapped_tones

    # === 旧路径：全局声调（向后兼容）===
    ...
```

### 2.2 参数传播链

`rhyme_book_name` 需要从入口一路传递到声调判断：

```
check_auto(text, genre, rhyme_book_name)
    └→ _check_tone(chars, pattern, rhyme_book_name)
          └→ _check_segment_match(chars, pattern, idx, rhyme_book_name)
                └→ _get_char_tones(char, rhyme_book_name)
```

涉及 4 个方法签名的修改，均添加 `rhyme_book_name: str = None` 可选参数。

---

## 3. 降级策略

当字符在指定韵书中查不到时，返回 `{'A'}`（任意声调），检测引擎视为「不确定」，不报错。

```
字在 char_dict 中？ ─ 否 ─→ {'A'}
         │ 是
指定了韵书？ ─ 否 ─→ 走全局 tones 旧路径
         │ 是
韵书中有该字？ ─ 否 ─→ {'A'}
         │ 是
韵部 tone_type 一致？ ─ 否 ─→ {'A'}（多音字）
         │ 是
         └→ 返回 {'P'} 或 {'Z'}
```

中华通韵目前覆盖率约 36.5%（7,691 / 21,070 字），大量罕用字会走降级路径。这是预期行为：覆盖率低 → 更多 `'A'` → 更少误报。

---

## 4. 数据变更

### 4.1 char_dict.json

每个字条目新增 `Zhonghua_Tongyun` 韵部映射：

```json
{
  "白": {
    "tones": ["入"],            // 全局声调（保留，向后兼容）
    "rhymes": {
      "Pingshuiyun": ["十一陌"],
      "Cilinzhengyun": ["第17部_入"],
      "Zhonghua_Tongyun": ["七哀_平"]   // ← 新增
    }
  }
}
```

### 4.2 rhyme_books.json

新增整套中华通韵韵书，包含 **32 个韵部**（16 韵组 × 平/仄），共 **8,452 条字条目**：

```json
{
  "Zhonghua_Tongyun": {
    "categories": {
      "一啊_平": { "tone_type": "P", "characters": [...] },
      "一啊_仄": { "tone_type": "Z", "characters": [...] },
      "七哀_平": { "tone_type": "P", "characters": ["白", ...] },
      ...
    }
  }
}
```

韵部命名规则：`{序号}{韵母}_平/仄`，`tone_type` 直接编码在韵部元数据中。

---

## 5. 对变体选择的影响

检测引擎在匹配格律时，对于有多个合法变体的位置（如「可平可仄」），会逐个尝试并选择错误最少的变体。由于声调推断现在受韵书影响，不同韵书下可能选出不同的最佳变体。

**示例**：某句含「白」字，格律要求该位置为平声：

| 韵书 | 白的声调 | 结果 |
|------|---------|------|
| 平水韵 | Z（仄） | 报错：仄声字出现在平声位 |
| 中华通韵 | P（平） | 通过 |

---

## 6. 向后兼容性

- 全局 `tones` 字段保留，未传 `rhyme_book_name` 时行为与 v1.3 完全一致
- 平水韵、词林正韵的检测结果不受影响（它们的韵部 `tone_type` 与全局 `tones` 的映射结果一致）
- API 端 `rhyme_book_name` 为可选参数，默认 `Pingshuiyun`

---

## 7. 测试覆盖

| 测试文件 | 覆盖内容 |
|---------|---------|
| `test_get_char_tones.py` | 韵书路径下的声调推断（含覆盖率统计断言 > 30%） |
| `test_check_tone.py` | 白在中华通韵下作为平声通过 vs 全局路径下作为仄声报错 |
| `test_check_auto.py` | 端到端：中华通韵不崩溃，tone 错误数 ≤ 平水韵 |
| `test_backward_compat.py` | 三套韵书的覆盖率差异统计 |

关键断言：
```python
# 白在中华通韵应为平声
assert checker._get_char_tones("白", "Zhonghua_Tongyun") == {"P"}

# 白在平水韵应为仄声
assert checker._get_char_tones("白", "Pingshuiyun") == {"Z"}

# 未指定韵书时走全局路径（入声→仄）
assert checker._get_char_tones("白") == {"Z"}
```

---

## 8. 已知限制

1. **中华通韵覆盖率低**（36.5%）：大量字返回 `'A'`，检测宽松度高于传统韵书
2. **韵律检测暂未接入**：当前仅声调（平仄）检测受韵书影响，押韵检测（rhyme matching）仍使用独立逻辑
3. **多音字处理粗糙**：同一韵书下归入不同声调的韵部时一律返回 `'A'`，未根据上下文消歧
