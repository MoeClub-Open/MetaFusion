/**
 * 首页预览与分区分页共用。先模拟网格按最短列落位，再尝试把相邻条目整组纵向阅读。
 * 只有明显省高时才切换，避免微小的图片尺寸差异让整区换序。返回每张卡所在的
 * 零基列号；不改变 DOM、焦点顺序、筛选结果或任何图片的比例。
 */
export function balancedShelfColumns(spans: readonly number[], columns: number): number[] | null {
  if (columns < 2 || spans.length <= columns) return null;
  const heights = Array<number>(columns).fill(0);
  for (const span of spans) {
    const shortest = heights.indexOf(Math.min(...heights));
    heights[shortest] += span;
  }
  const regular = Math.max(...heights);

  // 在整数像素上二分最小可行列高。连续装入直到超限，所需列数随上限单调递减。
  let low = Math.max(...spans);
  let high = Math.floor(regular * 0.9);
  let best: number[] | null = null;
  while (low <= high) {
    const limit = Math.floor((low + high) / 2);
    let column = 0;
    let used = 0;
    const plan = spans.map((span, index) => {
      // 末尾为剩余每列至少留一项，避免卡片集中在左侧。
      if (used + span > limit || spans.length - index < columns - column) {
        column++;
        used = 0;
      }
      used += span;
      return column;
    });
    if (column < columns) {
      best = plan;
      high = limit - 1;
    } else {
      low = limit + 1;
    }
  }
  return best;
}
