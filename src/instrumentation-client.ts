import { holdEarlyMenu } from "@/lib/early-menu";
import { holdEarlyTaps } from "@/lib/early-taps";

// Next runs this file before React begins with the page. The build with the 3D opening holds presses on the opening, the build
// without it the press on the header's menu button.
if (process.env.NEXT_PUBLIC_W8_EXPERIENCE === "1") holdEarlyTaps();
else holdEarlyMenu();
