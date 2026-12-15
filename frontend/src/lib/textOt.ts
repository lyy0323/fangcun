/**
 * 单字段纯文本 OT 引擎（Unicode 码点索引，与 Python collab/text_ot.py 严格同构）。
 *
 * Op 格式：(number | string)[]
 * - 正整数 n  : retain(n) — 保留 n 个 Unicode 码点
 * - 非空串 s  : insert(s) — 插入字符串 s
 * - 负整数 -n : delete(n) — 删除 n 个 Unicode 码点
 */

export type OpComponent = number | string;
export type TextOp = OpComponent[];

/** 将字符串拆为 Unicode 码点数组 */
export function toCodePoints(str: string): string[] {
  return Array.from(str);
}

/** UTF-16 code unit 下标 → Unicode 码点下标 */
export function utf16ToCodePointIndex(str: string, utf16Index: number): number {
  let cp = 0;
  let i = 0;
  const clamped = Math.max(0, Math.min(utf16Index, str.length));
  while (i < clamped) {
    const code = str.codePointAt(i)!;
    i += code > 0xffff ? 2 : 1;
    cp++;
  }
  return cp;
}

/** Unicode 码点下标 → UTF-16 code unit 下标 */
export function codePointToUtf16Index(str: string, cpIndex: number): number {
  let cp = 0;
  let i = 0;
  while (i < str.length && cp < cpIndex) {
    const code = str.codePointAt(i)!;
    i += code > 0xffff ? 2 : 1;
    cp++;
  }
  return i;
}

export function normalizeOp(ops: TextOp): TextOp {
  const out: TextOp = [];
  for (const comp of ops) {
    if (typeof comp === 'number') {
      if (!Number.isInteger(comp)) throw new Error('op number must be integer');
      if (comp === 0) continue;
      if (comp > 0) {
        if (out.length > 0 && typeof out[out.length - 1] === 'number' && (out[out.length - 1] as number) > 0) {
          out[out.length - 1] = (out[out.length - 1] as number) + comp;
        } else {
          out.push(comp);
        }
      } else {
        if (out.length > 0 && typeof out[out.length - 1] === 'number' && (out[out.length - 1] as number) < 0) {
          out[out.length - 1] = (out[out.length - 1] as number) + comp;
        } else {
          out.push(comp);
        }
      }
    } else if (typeof comp === 'string') {
      if (!comp) continue;
      if (out.length > 0 && typeof out[out.length - 1] === 'string') {
        out[out.length - 1] = (out[out.length - 1] as string) + comp;
      } else if (out.length > 0 && typeof out[out.length - 1] === 'number' && (out[out.length - 1] as number) < 0) {
        // 规范化：同一位置 insert 置于 delete 之前
        if (out.length >= 2 && typeof out[out.length - 2] === 'string') {
          out[out.length - 2] = (out[out.length - 2] as string) + comp;
        } else {
          out.splice(out.length - 1, 0, comp);
        }
      } else {
        out.push(comp);
      }
    } else {
      throw new Error('unsupported op component');
    }
  }
  return out;
}

export function opLengths(ops: TextOp): [number, number] {
  let baseLen = 0;
  let targetLen = 0;
  for (const comp of ops) {
    if (typeof comp === 'number') {
      if (comp > 0) {
        baseLen += comp;
        targetLen += comp;
      } else if (comp < 0) {
        baseLen += -comp;
      }
    } else {
      targetLen += toCodePoints(comp).length;
    }
  }
  return [baseLen, targetLen];
}

export function isNoop(ops: TextOp): boolean {
  for (const comp of ops) {
    if (typeof comp === 'string' && comp.length > 0) return false;
    if (typeof comp === 'number' && comp < 0) return false;
  }
  return true;
}

export function applyOp(text: string, ops: TextOp): string {
  const cps = toCodePoints(text);
  const [baseLen] = opLengths(ops);
  if (baseLen !== cps.length) {
    throw new Error(`baseLen mismatch: op expects ${baseLen}, text has ${cps.length}`);
  }
  const parts: string[] = [];
  let pos = 0;
  for (const comp of ops) {
    if (typeof comp === 'number') {
      if (comp > 0) {
        parts.push(cps.slice(pos, pos + comp).join(''));
        pos += comp;
      } else if (comp < 0) {
        pos += -comp;
      }
    } else {
      parts.push(comp);
    }
  }
  return parts.join('');
}

export function diffToOp(oldText: string, newText: string): TextOp {
  const oldCps = toCodePoints(oldText);
  const newCps = toCodePoints(newText);
  if (oldText === newText) {
    return oldCps.length > 0 ? [oldCps.length] : [];
  }

  let prefix = 0;
  const limit = Math.min(oldCps.length, newCps.length);
  while (prefix < limit && oldCps[prefix] === newCps[prefix]) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < oldCps.length - prefix &&
    suffix < newCps.length - prefix &&
    oldCps[oldCps.length - 1 - suffix] === newCps[newCps.length - 1 - suffix]
  ) {
    suffix++;
  }

  const delLen = oldCps.length - prefix - suffix;
  const insStr = newCps.slice(prefix, newCps.length - suffix).join('');
  const ops: TextOp = [];
  if (prefix > 0) ops.push(prefix);
  if (insStr) ops.push(insStr);
  if (delLen > 0) ops.push(-delLen);
  if (suffix > 0) ops.push(suffix);
  return normalizeOp(ops);
}

export function composeOp(op1: TextOp, op2: TextOp): TextOp {
  const [, target1] = opLengths(op1);
  const [base2] = opLengths(op2);
  if (target1 !== base2) {
    throw new Error(`compose length mismatch: ${target1} != ${base2}`);
  }

  const a = normalizeOp(op1);
  const b = normalizeOp(op2);
  const out: TextOp = [];
  let i = 0;
  let j = 0;
  let ca: OpComponent | undefined = a[0];
  let cb: OpComponent | undefined = b[0];

  const nextA = () => { i++; return a[i]; };
  const nextB = () => { j++; return b[j]; };

  while (ca !== undefined || cb !== undefined) {
    if (typeof ca === 'number' && ca < 0) {
      out.push(ca);
      ca = nextA();
      continue;
    }
    if (typeof cb === 'string') {
      out.push(cb);
      cb = nextB();
      continue;
    }
    if (ca === undefined || cb === undefined) {
      throw new Error('compose exhausted unexpectedly');
    }

    if (typeof ca === 'number' && ca > 0 && typeof cb === 'number' && cb > 0) {
      const m = Math.min(ca, cb);
      out.push(m);
      ca = ca > m ? ca - m : nextA();
      cb = cb > m ? cb - m : nextB();
    } else if (typeof ca === 'string' && typeof cb === 'number' && cb < 0) {
      const cps = toCodePoints(ca);
      const delN: number = -cb;
      if (cps.length > delN) {
        ca = cps.slice(delN).join('');
        cb = nextB();
      } else if (cps.length < delN) {
        cb = -(delN - cps.length);
        ca = nextA();
      } else {
        ca = nextA();
        cb = nextB();
      }
    } else if (typeof ca === 'string' && typeof cb === 'number' && cb > 0) {
      const cps = toCodePoints(ca);
      if (cps.length > cb) {
        out.push(cps.slice(0, cb).join(''));
        ca = cps.slice(cb).join('');
        cb = nextB();
      } else if (cps.length < cb) {
        out.push(ca);
        cb = cb - cps.length;
        ca = nextA();
      } else {
        out.push(ca);
        ca = nextA();
        cb = nextB();
      }
    } else if (typeof ca === 'number' && ca > 0 && typeof cb === 'number' && cb < 0) {
      const delN: number = -cb;
      if (ca > delN) {
        out.push(-delN);
        ca = ca - delN;
        cb = nextB();
      } else if (ca < delN) {
        out.push(-ca);
        cb = -(delN - ca);
        ca = nextA();
      } else {
        out.push(-ca);
        ca = nextA();
        cb = nextB();
      }
    } else {
      throw new Error('unexpected compose pair');
    }
  }
  return normalizeOp(out);
}

/**
 * 标准 TP1 并发转换：apply(apply(s, opA), opB') === apply(apply(s, opB), opA')
 * 同位置插入时 opA 排前（服务端先到优先）。
 */
export function transformOp(opA: TextOp, opB: TextOp): [TextOp, TextOp] {
  const [baseA] = opLengths(opA);
  const [baseB] = opLengths(opB);
  if (baseA !== baseB) {
    throw new Error(`transform base mismatch: ${baseA} != ${baseB}`);
  }

  const a = normalizeOp(opA);
  const b = normalizeOp(opB);
  const aPrime: TextOp = [];
  const bPrime: TextOp = [];

  let i = 0;
  let j = 0;
  let ca: OpComponent | undefined = a[0];
  let cb: OpComponent | undefined = b[0];

  const nextA = () => { i++; return a[i]; };
  const nextB = () => { j++; return b[j]; };

  while (ca !== undefined || cb !== undefined) {
    if (typeof ca === 'string') {
      const len = toCodePoints(ca).length;
      aPrime.push(ca);
      bPrime.push(len);
      ca = nextA();
      continue;
    }
    if (typeof cb === 'string') {
      const len = toCodePoints(cb).length;
      aPrime.push(len);
      bPrime.push(cb);
      cb = nextB();
      continue;
    }
    if (ca === undefined || cb === undefined) {
      throw new Error('transform exhausted unexpectedly');
    }

    if (typeof ca === 'number' && ca > 0 && typeof cb === 'number' && cb > 0) {
      const m = Math.min(ca, cb);
      aPrime.push(m);
      bPrime.push(m);
      ca = ca > m ? ca - m : nextA();
      cb = cb > m ? cb - m : nextB();
    } else if (typeof ca === 'number' && ca < 0 && typeof cb === 'number' && cb < 0) {
      const m = Math.min(-ca, -cb);
      ca = -ca > m ? ca + m : nextA();
      cb = -cb > m ? cb + m : nextB();
    } else if (typeof ca === 'number' && ca < 0 && typeof cb === 'number' && cb > 0) {
      const m = Math.min(-ca, cb);
      aPrime.push(-m);
      ca = -ca > m ? ca + m : nextA();
      cb = cb > m ? cb - m : nextB();
    } else if (typeof ca === 'number' && ca > 0 && typeof cb === 'number' && cb < 0) {
      const m = Math.min(ca, -cb);
      bPrime.push(-m);
      ca = ca > m ? ca - m : nextA();
      cb = -cb > m ? cb + m : nextB();
    } else {
      throw new Error('unexpected transform pair');
    }
  }
  return [normalizeOp(aPrime), normalizeOp(bPrime)];
}

/** 根据远端 TextOp 平移本地 Unicode 码点光标位置 */
export function transformCursor(cpIndex: number, op: TextOp): number {
  let pos = 0;
  let next = cpIndex;
  for (const comp of op) {
    if (typeof comp === 'number') {
      if (comp > 0) {
        pos += comp;
      } else if (comp < 0) {
        const delN = -comp;
        if (pos < next) {
          const removedBefore = Math.min(delN, next - pos);
          next -= removedBefore;
        }
        // 删除不推进新文本位置，但消耗旧文本区间：已折算到 next，pos 保持同步
      }
    } else {
      const insN = toCodePoints(comp).length;
      if (pos <= next) {
        next += insN;
      }
      pos += insN;
    }
  }
  return Math.max(0, next);
}

/** 客户端标题 OT 三态机（Synchronized / AwaitingConfirm / AwaitingWithBuffer） */
export class TitleOtClient {
  public rev: number;
  private state:
    | { kind: 'sync' }
    | { kind: 'await'; outstanding: TextOp }
    | { kind: 'buffer'; outstanding: TextOp; buffer: TextOp };

  constructor(rev: number) {
    this.rev = rev;
    this.state = { kind: 'sync' };
  }

  reset(rev: number): void {
    this.rev = rev;
    this.state = { kind: 'sync' };
  }

  isSynced(): boolean {
    return this.state.kind === 'sync';
  }

  /** 本地产生编辑 Op；返回应立即发送给服务端的 { baseRev, ops }（或 null 表示已入缓冲） */
  applyClient(op: TextOp): { baseRev: number; ops: TextOp } | null {
    if (isNoop(op)) return null;
    if (this.state.kind === 'sync') {
      this.state = { kind: 'await', outstanding: op };
      return { baseRev: this.rev, ops: op };
    }
    if (this.state.kind === 'await') {
      this.state = { kind: 'buffer', outstanding: this.state.outstanding, buffer: op };
      return null;
    }
    this.state = {
      kind: 'buffer',
      outstanding: this.state.outstanding,
      buffer: composeOp(this.state.buffer, op),
    };
    return null;
  }

  /** 收到服务端 ACK；若缓冲区有待发操作，返回下一条待发 { baseRev, ops } */
  serverAck(newRev: number): { baseRev: number; ops: TextOp } | null {
    this.rev = newRev;
    if (this.state.kind === 'await') {
      this.state = { kind: 'sync' };
      return null;
    }
    if (this.state.kind === 'buffer') {
      const next = this.state.buffer;
      this.state = { kind: 'await', outstanding: next };
      return { baseRev: this.rev, ops: next };
    }
    return null;
  }

  /** 收到远端 Op；返回转换后可直接应用到本地当前标题的 Op */
  applyServer(remoteOp: TextOp, newRev: number): TextOp {
    this.rev = newRev;
    if (this.state.kind === 'sync') {
      return remoteOp;
    }
    if (this.state.kind === 'await') {
      const [remotePrime, outPrime] = transformOp(remoteOp, this.state.outstanding);
      this.state = { kind: 'await', outstanding: outPrime };
      return remotePrime;
    }
    const [remote1, outPrime] = transformOp(remoteOp, this.state.outstanding);
    const [remote2, bufPrime] = transformOp(remote1, this.state.buffer);
    this.state = { kind: 'buffer', outstanding: outPrime, buffer: bufPrime };
    return remote2;
  }
}
