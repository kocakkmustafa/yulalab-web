import type { ReactNode } from "react";
import { SegmentMessages } from "@/components/layout/SegmentMessages";

export default function Layout({ children, params }: { children: ReactNode; params: Promise<{ locale: string }> }) {
  return <SegmentMessages segment="delete-account" params={params}>{children}</SegmentMessages>;
}
