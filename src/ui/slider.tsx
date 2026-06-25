import { forwardRef, type ComponentProps } from "react";
import { cn } from "@/lib/utils";

/** 滑块：原生 input[type=range]，样式见 index.css 的 .ui-slider，触控区 ≥44px */
const Slider = forwardRef<HTMLInputElement, ComponentProps<"input">>(
  ({ className, type = "range", ...props }, ref) => (
    <input
      type={type}
      ref={ref}
      className={cn("ui-slider w-full", className)}
      {...props}
    />
  )
);
Slider.displayName = "Slider";

export { Slider };
