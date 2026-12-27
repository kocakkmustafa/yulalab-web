import { holdEarlyTaps } from "@/lib/early-taps";

// Next runs this file before React begins with the page. Only the build with the 3D opening has something to hold.
if (process.env.NEXT_PUBLIC_W8_EXPERIENCE === "1") holdEarlyTaps();
