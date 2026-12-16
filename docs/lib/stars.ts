export function formatStarCount(count: number): string {
  if (!Number.isFinite(count) || count <= 0) {
    return "0";
  }

  if (count >= 1000) {

    return `${(count / 1000).toFixed(1).replace(/\.0$/, "")}K+`;
  }

  return `${Math.floor(count)}+`;
}
