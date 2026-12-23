import { InlineScript } from "@/components/common/InlineScript";

/** Behind the 3D opening, only on a build with it on. What the script does: src/lib/page-without-3d.ts. */
export function PageWithout3d() {
  return <InlineScript name="without3d" />;
}
