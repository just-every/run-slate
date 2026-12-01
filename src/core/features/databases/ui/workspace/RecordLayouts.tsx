import { useState } from "react";
import { displayDate } from "../../../../app/ui/displayDate";
import { recordDate, recordDateTime } from "../../../../client/recordDates";
import { TableView, type TableGrouping } from "../views/TableView";
import { ListView } from "../views/ListView";
import { GalleryView } from "../views/GalleryView";
import { BoardView } from "../views/BoardView";
import { CalendarView } from "../views/CalendarView";
import { TimelineView } from "../views/TimelineView";
import type { RecordViewProps } from "../views/shared";
import type { ColumnCalculation, CalculationKind } from "../types";
import {
  fieldView,
  type QueryDto,
  type ViewDto,
  type FieldDto,
} from "../../../../client/records";
import type { ReferenceLabel } from "../../../../client/useRecordReferences";
import { isGroupableField } from "../../grouping";

function tableGrouping(
  field: FieldDto,
  groups: QueryDto["groups"][number]["groups"],
  records: RecordViewProps["records"],
  stored: ReadonlyMap<string, QueryDto["records"][number]>,
  references: ReadonlyMap<string, ReferenceLabel>,
  hideEmpty: boolean,
  onHideEmpty: TableGrouping["onHideEmpty"],
  onGroupMove: (recordId: string, value: unknown) => void,
): TableGrouping {
  const presentation = fieldView(field);
  const displayed = new Map(records.map((record) => [record.id, record]));
  const options = new Map(presentation.options?.map((option) => [option.id, option]));
  const label = (value: unknown) => {
    if (value == null) return "No value";
    if (field.type === "checkbox") return value === true ? "Checked" : "Unchecked";
    if (field.type === "date") {
      const date = String(value);
      return /^\d{4}-\d{2}-\d{2}$/.test(date) ? recordDate(date) : displayDate(date, true);
    }
    if (field.type === "person") return references.get(String(value))?.label ?? "Unavailable member";
    return options.get(String(value))?.label ?? String(value);
  };
  // Configured choices remain move destinations even when their empty buckets are hidden.
  const destinations = new Map(groups.map(({ value }) => [JSON.stringify(value), value]));
  destinations.set("null", null);
  for (const value of field.type === "checkbox" ? [true, false] : options.keys()) {
    destinations.set(JSON.stringify(value), value);
  }
  const targets = Array.from(destinations)
    .filter(([, value]) => field.type !== "person" || value == null || references.has(String(value)))
    .map(([id, value]) => ({ id, label: label(value) }));
  function moveTargets(recordId: string, sourceId: string) {
    const record = stored.get(recordId);
    if (!presentation.editable || !isGroupableField(field.type) || !record?.canEdit) return [];
    const value = record.values[field.id];
    // Moving one assignment must not clear the other assignees.
    const multipleAssignees = field.type === "person" && Array.isArray(value) && value.length > 1;
    return targets.filter(({ id }) => id !== sourceId && !(multipleAssignees && id === "null"));
  }
  return {
    fieldName: field.name,
    groups: groups.flatMap(({ value, pageIds }) => {
      const rows = pageIds.flatMap((id) => {
        const record = displayed.get(id);
        return record ? [record] : [];
      });
      return hideEmpty && !rows.length ? [] : [{
        id: JSON.stringify(value),
        label: label(value),
        colour: options.get(String(value))?.colour ?? "neutral",
        count: rows.length,
        records: rows,
      }];
    }),
    hideEmpty,
    onHideEmpty,
    moveTargets,
    onMove: (recordId, sourceId, targetId) => {
      if (!moveTargets(recordId, sourceId).some(({ id }) => id === targetId)) return;
      const target = destinations.get(targetId);
      if (field.type !== "person" || target == null) {
        onGroupMove(recordId, target);
        return;
      }
      const current = stored.get(recordId)?.values[field.id];
      const source = destinations.get(sourceId);
      const remaining = Array.isArray(current) ? current.filter((value) => value !== source) : [];
      onGroupMove(recordId, [...new Set([...remaining, target])]);
    },
  };
}

export function RecordLayouts({
  view,
  canEditStructure,
  query,
  rawFields,
  rawRecords,
  references,
  props,
  onGroupMove,
  onHideEmpty,
  onCalculation,
  onCreateRequiredField,
}: {
  view: ViewDto;
  canEditStructure: boolean;
  query: QueryDto;
  rawFields: FieldDto[];
  rawRecords: QueryDto["records"];
  references: ReadonlyMap<string, ReferenceLabel>;
  props: RecordViewProps;
  onGroupMove: (recordId: string, value: unknown) => void;
  onHideEmpty: (hide: boolean) => void;
  onCreateRequiredField:(kind:"select"|"date")=>void;
  onCalculation: (fieldId: string, kind: CalculationKind) => void;
}) {
  const [month, setMonth] = useState(() => new Date());
  const groupSetting = view.groups[0];
  const groupField = rawFields.find((field) => field.id === groupSetting?.field);
  const grouped = query.groups.find((group) => group.field === groupSetting?.field);
  if (view.layout === "list") return <ListView {...props} />;
  if (view.layout === "gallery") return <GalleryView {...props} />;
  if (view.layout === "board") {
    const fieldId = groupSetting?.field;
    if (!grouped)
      return (
        <section><p>Choose a grouping field in View settings to arrange this board.</p>{canEditStructure?<button onClick={()=>onCreateRequiredField("select")}>Create a grouping field</button>:null}</section>
      );
    return (
      <BoardView
        groups={grouped.groups.map((group, index) => ({
          id: String(index),
          label: group.value == null ? "No value"
            : groupField?.type === "date" ? recordDate(String(group.value))
            : groupField && ["created-at", "updated-at"].includes(groupField.type)
              ? displayDate(String(group.value), true) : String(group.value),
          colour: "neutral",
          count: group.count,
          records: props.records.filter((record) =>
            group.pageIds.includes(record.id),
          ),
        }))}
        groupFieldName={
          rawFields.find((field) => field.id === fieldId)?.name ?? "Group"
        }
        cardFields={props.fields}
        showRecordIcon={props.showRecordIcon}
        canEditRecords={props.canEditRecords}
        canEditStructure={canEditStructure}
        canMoveBetweenGroups={
          props.canEditRecords &&
          !!fieldId &&
          !rawFields.find((field) => field.id === fieldId)?.readOnly
        }
        hideEmptyGroups={view.groups[0]?.hideEmpty ?? false}
        onHideEmptyGroupsChange={onHideEmpty}
        recordLink={props.recordLink}
        onOpenLink={props.onOpenLink}
        onMoveRecord={(id, index) =>
          onGroupMove(id, grouped.groups[Number(index)].value)
        }
        onNewRecordInGroup={() => props.onNewRecord()}
      />
    );
  }
  if (view.layout === "calendar" || view.layout === "timeline") {
    const fieldId = String(view.display.dateField ?? "");
    const field = rawFields.find((field) => field.id === fieldId);
    if (!field)
      return (
        <section><p>Choose a date field in View settings to place records in time.</p>{canEditStructure?<button onClick={()=>onCreateRequiredField("date")}>Create a date field</button>:null}</section>
      );
    const dates = rawRecords.flatMap((record) => {
      const value = record.values[fieldId];
      const time = typeof value === "string" ? recordDateTime(value).getTime() : NaN;
      const shown = props.records.find((item) => item.id === record.pageId);
      return Number.isFinite(time) && shown ? [{ time, record: shown }] : [];
    });
    if (view.layout === "timeline") {
      const min = dates.length
          ? Math.min(...dates.map((item) => item.time))
          : Date.now(),
        max = dates.length ? Math.max(...dates.map((item) => item.time)) : min;
      const span = Math.max(86400000, max - min);
      return (
        <TimelineView
          bars={dates.map((item) => ({
            record: item.record,
            startPercent: ((item.time - min) / span) * 90,
            widthPercent: 2,
            rangeLabel: recordDate(new Date(item.time).toISOString()),
          }))}
          columnLabels={[
            recordDate(new Date(min).toISOString()),
            recordDate(new Date(min + span / 2).toISOString()),
            recordDate(new Date(min + span).toISOString()),
          ]}
          dateFieldName={field.name}
          showRecordIcon={props.showRecordIcon}
          recordLink={props.recordLink}
        />
      );
    }
    const start = new Date(month.getFullYear(), month.getMonth(), 1);
    start.setDate(start.getDate() - start.getDay());
    const key = (date: Date) =>
      `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
    const days = Array.from({ length: 42 }, (_, index) => {
      const day = new Date(start);
      day.setDate(day.getDate() + index);
      return {
        id: key(day),
        label: String(day.getDate()),
        inCurrentMonth: day.getMonth() === month.getMonth(),
        isToday: key(day) === key(new Date()),
        records: dates
          .filter((item) => key(new Date(item.time)) === key(day))
          .map((item) => item.record),
      };
    });
    return (
      <CalendarView
        monthLabel={month.toLocaleDateString(undefined, {
          month: "long",
          year: "numeric",
        })}
        weekdayLabels={["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]}
        days={days}
        dateFieldName={field.name}
        showRecordIcon={props.showRecordIcon}
        recordLink={props.recordLink}
        onPreviousMonth={() =>
          setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))
        }
        onNextMonth={() =>
          setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))
        }
        onToday={() => setMonth(new Date())}
      />
    );
  }
  const names: Record<string, CalculationKind> = {
    min: "minimum",
    max: "maximum",
    avg: "average",
  };
  const calculations = Object.fromEntries(
    Object.entries(view.calculations).map(([id, kind]) => [
      id,
      {
        kind: names[kind] ?? (kind as CalculationKind),
        display:
          query.calculations[id] == null ? "—" : String(query.calculations[id]),
      },
    ]),
  ) as Record<string, ColumnCalculation>;
  const stored = new Map(rawRecords.map((record) => [record.pageId, record]));
  return (
    <TableView
      {...props}
      canEditStructure={canEditStructure}
      canEditRecord={(recordId) => stored.get(recordId)?.canEdit === true}
      grouping={groupField && grouped
        ? tableGrouping(groupField, grouped.groups, props.records, stored, references, groupSetting.hideEmpty ?? false, onHideEmpty, onGroupMove)
        : undefined}
      calculations={calculations}
      titleColumnLabel="Name"
      onCalculationChange={onCalculation}
    />
  );
}
