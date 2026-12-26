'use client';

import type { ReactNode } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatCompact, formatNumber } from '@/lib/format';
import { cn } from '@/lib/utils';

interface Point {
  label: string;
  title: string;
  value: number | null;
  /** More numbers of the same day, shown on hover only. */
  extra?: [string, string][];
}

function PointTooltip({
  active,
  payload,
  name,
  format,
}: {
  active?: boolean;
  payload?: readonly { payload?: unknown }[];
  name: string;
  format: (value: number) => string;
}) {
  const point = payload?.[0]?.payload as Point | undefined;
  if (!active || !point || point.value === null) return null;
  const lines: [string, string][] = [[name, format(point.value)], ...(point.extra ?? [])];
  return (
    <div className="rounded-lg border bg-card px-3 py-2 text-xs shadow-lg">
      <p className="mb-1 font-medium">{point.title}</p>
      {lines.map(([label, value]) => (
        <p key={label} className="flex justify-between gap-6 text-muted-foreground">
          {label}
          <span className="tabular text-foreground">{value}</span>
        </p>
      ))}
    </div>
  );
}

/** One measure over time: bars for amounts, a line for rates. */
export function TimeChart({
  points,
  name,
  kind,
  format = formatNumber,
  axisFormat = formatCompact,
  domain,
}: {
  points: Point[];
  name: string;
  kind: 'bars' | 'line';
  format?: (value: number) => string;
  axisFormat?: (value: number) => string;
  domain?: [number, number];
}) {
  const axes = (
    <>
      <CartesianGrid vertical={false} stroke="var(--border)" />
      <XAxis
        dataKey="label"
        tickLine={false}
        axisLine={{ stroke: 'var(--border)' }}
        tick={{ fill: 'var(--muted-foreground)', fontSize: 11 }}
        minTickGap={24}
        tickMargin={8}
      />
      <YAxis
        width={44}
        tickLine={false}
        axisLine={false}
        tick={{ fill: 'var(--muted-foreground)', fontSize: 11 }}
        tickFormatter={axisFormat}
        allowDecimals={!!domain}
        {...(domain && { domain })}
      />
      <Tooltip
        isAnimationActive={false}
        cursor={kind === 'bars' ? { fill: 'var(--muted)' } : { stroke: 'var(--muted-foreground)' }}
        content={({ active, payload }) => <PointTooltip {...{ active, payload, name, format }} />}
      />
    </>
  );
  const margin = { top: 8, right: 8, bottom: 0, left: 0 };
  return (
    <div role="img" aria-label={`${name} grafiği`} className="h-60">
      <ResponsiveContainer width="100%" height="100%">
        {kind === 'bars' ? (
          <BarChart data={points} margin={margin} barCategoryGap={2}>
            {axes}
            <Bar
              dataKey="value"
              fill="var(--series-1)"
              radius={[4, 4, 0, 0]}
              maxBarSize={28}
              isAnimationActive={false}
            />
          </BarChart>
        ) : (
          <LineChart data={points} margin={margin}>
            {axes}
            <Line
              dataKey="value"
              stroke="var(--series-1)"
              strokeWidth={2}
              dot={{ r: points.length > 40 ? 0 : 3, fill: 'var(--series-1)', strokeWidth: 0 }}
              activeDot={{ r: 5, stroke: 'var(--card)', strokeWidth: 2 }}
              isAnimationActive={false}
            />
          </LineChart>
        )}
      </ResponsiveContainer>
    </div>
  );
}

/** Ranked amounts with their labels, which also serves as its own table. */
export function BarList({
  items,
  empty,
}: {
  items: { id: string; label: ReactNode; value: number; note?: string }[];
  empty: string;
}) {
  if (items.length === 0) {
    return <p className="py-8 text-center text-[13px] text-muted-foreground">{empty}</p>;
  }
  const max = Math.max(...items.map(({ value }) => value), 1);
  return (
    <ul className="space-y-3.5">
      {items.map(({ id, label, value, note }) => (
        <li key={id}>
          <div className="mb-1.5 flex justify-between gap-4 text-[13px]">
            <span className="min-w-0 truncate">{label}</span>
            <span className="tabular shrink-0">
              {formatNumber(value)}
              {note && <span className="ml-2 text-muted-foreground">{note}</span>}
            </span>
          </div>
          <div className="h-2 rounded bg-muted">
            <div
              className="h-full rounded bg-series"
              style={{ width: `${(value / max) * 100}%` }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

/** How much of a limit is used. */
export function Meter({
  label,
  used,
  limit,
}: {
  label: string;
  used: number;
  limit: number | null;
}) {
  const share = limit === null ? 0 : limit === 0 ? 1 : Math.min(used / limit, 1);
  const color = share >= 1 ? 'bg-critical' : share >= 0.8 ? 'bg-[#fbb315]' : 'bg-series';
  const state = share >= 1 ? ' · doldu' : share >= 0.8 ? ' · dolmak üzere' : '';
  return (
    <div>
      <div className="mb-1.5 flex justify-between gap-3 text-xs">
        <span className="text-muted-foreground">
          {label}
          {state}
        </span>
        <span className="tabular">
          {formatNumber(used)} / {limit === null ? 'sınırsız' : formatNumber(limit)}
        </span>
      </div>
      <div
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={limit ?? used}
        aria-valuenow={used}
        className="h-1.5 overflow-hidden rounded bg-muted"
      >
        <div className={cn('h-full rounded', color)} style={{ width: `${share * 100}%` }} />
      </div>
    </div>
  );
}
