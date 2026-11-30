// 几个选项只能选一个、没有单独「拒绝」的卡片：每个选项一个按钮，第一个是主要按钮（DESIGN.md「组件」有争议）。
// 选了哪个怎么处理由调用方决定，这里只管画按钮和不可用状态。
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function OptionButtons({
  options,
  disabled,
  onPick,
  className,
}: {
  options: string[];
  disabled?: boolean;
  onPick: (index: number) => void;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-wrap gap-2", className)}>
      {options.map((label, i) => (
        <Button
          key={i}
          variant={i === 0 ? "primary" : "secondary"}
          disabled={disabled}
          onClick={() => onPick(i)}
        >
          {label}
        </Button>
      ))}
    </div>
  );
}
