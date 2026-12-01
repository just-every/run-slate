import { useId } from "react";
import { Plus } from "lucide-react";
import { Switch } from "../../../../ui";
import { knowledgeNoun } from "../../../../shared/knowledge/vocabulary";
import { FieldCell, FieldGlyph, fieldTypeLabel } from "../fields";
import { RecordTitle } from "../RecordTitle";
import type { CalculationKind, ColumnCalculation, DatabaseRecord, RecordGroup } from "../types";
import { CalculationFooterCell } from "./CalculationFooterCell";
import { MoveRecordMenu } from "./MoveRecordMenu";
import { TableScrollRegion } from "./TableScrollRegion";
import type { RecordViewProps } from "./shared";

export interface TableGrouping {
  fieldName: string;
  groups: readonly RecordGroup[];
  hideEmpty: boolean;
  onHideEmpty: (hide: boolean) => void;
  moveTargets: (recordId: string, sourceId: string) => readonly { id: string; label: string }[];
  onMove: (recordId: string, sourceId: string, targetId: string) => void;
}

/**
 * `DB-004` table layout. Typed columns each carrying their type glyph, inline
 * editing, and the per-column calculation footer `DB-007` describes. The grid
 * scrolls sideways inside its own container so the page never does.
 */
export function TableView({
  fields,
  records,
  showRecordIcon,
  canEditRecords,
  canEditStructure = canEditRecords,
  canEditRecord = () => canEditRecords,
  grouping,
  calculations,
  titleColumnLabel,
  lock = null,
  recordLink,
  onValueChange,
  onEditValue,
  onOpenLink,
  onNewRecord,
  onCalculationChange,
  className,
}: RecordViewProps & {
  canEditStructure?: boolean;
  canEditRecord?: (recordId: string) => boolean;
  grouping?: TableGrouping;
  calculations: Readonly<Record<string, ColumnCalculation>>;
  /** The name of the field that holds the record's title. */
  titleColumnLabel: string;
  onCalculationChange: (fieldId: string, kind: CalculationKind) => void;
}) {
  const tableId = useId();
  function renderRow(record: DatabaseRecord, groupId?: string) {
    const editable = canEditRecord(record.id);
    return (
      <tr className="border-b border-line hover:bg-sidebar/60" key={record.id}>
        {/* No left padding: the record button carries its own inset, so the icon lands on the page's content edge. */}
        <td className="h-9 max-w-64 pr-2 pl-0 align-middle">
          <div className="flex items-center gap-1">
            <RecordTitle
              className="w-full"
              icon={record.icon}
              link={recordLink(record.id)}
              showIcon={showRecordIcon}
              title={record.title}
            />
            {editable && grouping && groupId !== undefined ? (
              <MoveRecordMenu
                title={record.title}
                targets={grouping.moveTargets(record.id, groupId)}
                onMove={(targetId) => grouping.onMove(record.id, groupId, targetId)}
              />
            ) : null}
          </div>
        </td>
        {fields.map((field) => (
          <td className="h-9 max-w-64 px-2 align-middle" key={field.id}>
            <FieldCell
              density="cell"
              editable={editable && field.editable}
              field={field}
              onEdit={() => onEditValue(record.id, field.id)}
              onOpenLink={onOpenLink}
              onValueChange={(_fieldId, next) => onValueChange(record.id, field.id, next)}
              value={record.values[field.id] ?? null}
            />
          </td>
        ))}
      </tr>
    );
  }

  return (
    <TableScrollRegion className={className} toolbar={grouping ? (
        <div className="flex flex-wrap items-center justify-between gap-2 px-2 py-1">
          <p className="text-tiny text-ink-muted">Grouped by {grouping.fieldName}</p>
          <label className="flex items-center gap-2 text-tiny text-ink-muted">
            Hide empty groups
            <Switch
              disabled={!canEditStructure}
              checked={grouping.hideEmpty}
              onCheckedChange={grouping.onHideEmpty}
            />
          </label>
        </div>
      ) : null}>
      <table className="w-full table-fixed border-collapse text-ui" style={{minWidth:`${(fields.length+1)*144}px`}}>
        <thead>
          <tr className="border-b border-line">
            <th className={`${fields.length===1?"w-1/2":"w-64"} h-8 px-2 text-left text-tiny font-medium whitespace-nowrap text-ink-muted`} scope="col">
              <span className="flex items-center gap-1.5">
                <FieldGlyph className="size-3.5 text-ink-faint" type="text" />
                {titleColumnLabel}
              </span>
            </th>
            {fields.map((field) => (
              <th
                className="h-8 min-w-36 px-2 text-left text-tiny font-medium whitespace-nowrap text-ink-muted"
                key={field.id}
                scope="col"
              >
                <span className="flex items-center gap-1.5">
                  <FieldGlyph className="size-3.5 text-ink-faint" type={field.type} />
                  {field.name}
                  <span className="sr-only"> — {fieldTypeLabel[field.type]}</span>
                </span>
              </th>
            ))}
          </tr>
        </thead>

        {grouping?.groups.map((group, index) => {
          const labelId = `${tableId}-group-${index}`;
          return (
            <tbody aria-labelledby={labelId} key={group.id}>
              <tr className="border-b border-line bg-sidebar/60">
                <th className="h-8 px-2 text-left text-ui font-medium" colSpan={fields.length + 1} scope="rowgroup">
                  <span id={labelId}>{group.label}</span>
                  <span className="ml-2 text-tiny font-normal text-ink-muted">
                    {group.count} {knowledgeNoun("record")}{group.count === 1 ? "" : "s"}
                  </span>
                </th>
              </tr>
              {group.records.map((record) => renderRow(record, group.id))}
            </tbody>
          );
        })}
        <tbody>
          {!grouping ? records.map((record) => renderRow(record)) : null}
          <tr>
            <td className="p-0" colSpan={fields.length + 1}>
              <button
                className="flex h-9 w-full items-center gap-1.5 px-2 text-left text-ui text-ink-muted transition-colors hover:bg-sidebar-hover hover:text-ink disabled:opacity-50"
                disabled={!canEditRecords}
                onClick={onNewRecord}
                type="button"
              >
                <Plus aria-hidden="true" className="size-3.5" />
                New {knowledgeNoun("record")}
              </button>
            </td>
          </tr>
        </tbody>

        <tfoot className="border-t border-line">
          <tr>
            <td className="px-2">
              <span className="text-tiny text-ink-muted">
                {records.length} {knowledgeNoun("record")}
                {records.length === 1 ? "" : "s"}
              </span>
            </td>
            {fields.map((field) => (
              <td className="px-0" key={field.id}>
                <CalculationFooterCell
                  calculation={calculations[field.id]}
                  disabled={!canEditStructure || lock !== null}
                  fieldName={field.name}
                  onChange={(kind) => onCalculationChange(field.id, kind)}
                />
              </td>
            ))}
          </tr>
        </tfoot>
      </table>
    </TableScrollRegion>
  );
}
