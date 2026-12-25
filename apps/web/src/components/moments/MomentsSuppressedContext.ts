import { createContext } from "react";

/** `true` where moments must never show (the side chat); the main new chat leaves it `false`. */
export const MomentsSuppressedContext = createContext(false);
