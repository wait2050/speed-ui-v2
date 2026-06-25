import { forwardRef, type ButtonHTMLAttributes } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

/** 按钮变体配置（cva） */
const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-full text-sm font-medium transition-all duration-300 ease-out disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-bg active:scale-[0.98]",
  {
    variants: {
      variant: {
        // 主按钮：粉紫渐变背景（bg-accent 兜底，确保旧版工具链也能显示粉色）
        default:
          "bg-linear-to-r from-accent to-accent-2 bg-accent text-white shadow-soft hover:opacity-90",
        secondary: "bg-hover text-text border border-border hover:bg-accent/10",
        destructive: "bg-red-500 text-white hover:bg-red-600",
        outline: "border border-border bg-card text-text hover:bg-hover",
        ghost: "text-text hover:bg-hover",
      },
      size: {
        default: "h-11 px-6 min-w-[44px]",
        sm: "h-9 px-3 min-w-[36px]",
        lg: "h-12 px-8 min-w-[48px]",
        icon: "h-11 w-11",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
);

export interface ButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  /** asChild 接口预留（暂未实现 Slot，降级为普通 button） */
  asChild?: boolean;
}

const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild: _asChild, ...props }, ref) => {
    return (
      <button
        ref={ref}
        className={cn(buttonVariants({ variant, size }), className)}
        {...props}
      />
    );
  }
);
Button.displayName = "Button";

export { Button, buttonVariants };
