import { useState } from 'react';
import type { AuthorStamp } from '../lib/types';

function SingleAvatar({ author, size }: { author: AuthorStamp; size: number }) {
  const [imgFailed, setImgFailed] = useState(false);
  const safeAvatar = typeof author.avatar === 'string' && /^https?:\/\//i.test(author.avatar.trim())
    ? author.avatar.trim()
    : null;
  const showImg = !!safeAvatar && !imgFailed;
  const firstChar = (author.name || '?').trim().charAt(0) || '?';

  return (
    <div
      className="rounded-full flex items-center justify-center shrink-0 overflow-hidden select-none ring-[1.5px] ring-[var(--bg-card)]"
      style={{
        width: size,
        height: size,
        backgroundColor: showImg ? 'var(--bg-card)' : author.color || '#557799',
        color: '#ffffff',
        fontSize: Math.max(9, Math.round(size * 0.52)),
        lineHeight: 1,
        fontWeight: 600,
      }}
      title={author.name}
    >
      {showImg ? (
        <img
          src={author.avatar!}
          alt={author.name}
          className="w-full h-full object-cover"
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
        />
      ) : (
        <span>{firstChar}</span>
      )}
    </div>
  );
}

interface AvatarStackProps {
  authors: AuthorStamp[];
  /** 最多展示头像个数（画布默认 2，顶栏在线列表可设 4–5） */
  maxVisible?: number;
  /** 若调用方已提前截断 authors，可直接传入额外溢出人数 */
  overflowCount?: number;
  size?: number;
  className?: string;
}

/**
 * 半交叠圆形头像组：
 * - 有南洋吟游头像展示图片（加载失败自动回退笔名首字）
 * - 游客展示代表色底 + 笔名首字
 * - 超过 maxVisible 时在右侧追加灰色圆形角标 "+X"
 */
export function AvatarStack({
  authors,
  maxVisible = 2,
  overflowCount,
  size = 18,
  className = '',
}: AvatarStackProps) {
  if (authors.length === 0) return null;
  const visible = authors.slice(0, maxVisible);
  const extra = overflowCount !== undefined
    ? overflowCount
    : Math.max(0, authors.length - maxVisible);

  const overlapPx = Math.max(4, Math.round(size * 0.32));

  return (
    <div className={`inline-flex items-center ${className}`}>
      {visible.map((a, idx) => (
        <div key={a.id} style={idx > 0 ? { marginLeft: -overlapPx } : undefined}>
          <SingleAvatar author={a} size={size} />
        </div>
      ))}
      {extra > 0 && (
        <div
          className="rounded-full flex items-center justify-center shrink-0 select-none ring-[1.5px] ring-[var(--bg-card)] bg-gray-400/90 dark:bg-gray-600 text-white font-medium"
          style={{
            width: size,
            height: size,
            marginLeft: -overlapPx,
            fontSize: Math.max(8, Math.round(size * 0.44)),
            lineHeight: 1,
          }}
          title={`还有 ${extra} 位诗友`}
        >
          +{extra}
        </div>
      )}
    </div>
  );
}
