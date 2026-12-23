export function presentationImageUrl(path: string): string {
  return path.endsWith("/icon.png") ? `/_next/image?url=${encodeURIComponent(path)}&w=640&q=75` : path;
}
