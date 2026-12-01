import { MoveRight } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "../../../../ui";

export function MoveRecordMenu({ title, targets, onMove }: {
  title: string;
  targets: readonly { id: string; label: string }[];
  onMove: (groupId: string) => void;
}) {
  if (!targets.length) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`Move ${title} to another group`}
        data-tooltip="Move group"
        data-tooltip-align="end"
        className="shrink-0 rounded-control p-1 text-ink-faint transition-colors hover:bg-sidebar-hover hover:text-ink"
      >
        <MoveRight aria-hidden="true" className="size-3.5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>Move to</DropdownMenuLabel>
        {targets.map((target) => (
          <DropdownMenuItem key={target.id} onSelect={() => onMove(target.id)}>
            {target.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
