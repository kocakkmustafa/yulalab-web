// WEB-008: framer-motion's animation features in their own chunk, loaded by MotionProvider
// through LazyMotion's async `features` after hydration (not part of the first-load JS).
import { domAnimation } from "framer-motion";

export default domAnimation;
