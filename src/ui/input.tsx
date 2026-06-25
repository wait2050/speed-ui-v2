import { forwardRef, type InputHTMLAttributes } from "react";
import { cn } from "@/lib/utils";

/** 输入框：44px 高，圆角 12px（rounded-sm），focus 时粉紫边框 */
const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(
  ({ className, type, ...props }, ref) => (
    <input
      type={type}
      ref={ref}
      className={cn(
        "flex h-11 w-full rounded-sm border border-border bg-card px-3 py-2 text-sm text-text placeholder:text-text-placeholder transition-colors duration-150 focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30 disabled:cursor-not-allowed disabled:opacity-50",
        className
      )}
      {...props}
    />
  )
);
Input.displayName = "Input";

export { Input };
