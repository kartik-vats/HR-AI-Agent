"use client";

import React from "react";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  Legend,
} from "recharts";
import { useTheme } from "./ThemeProvider";
import { useCurrency } from "./CurrencyProvider";

export function FinancialBarChart({
  title,
  data,
  series,
  onBarClick,
}: {
  title: string;
  data: Array<Record<string, string | number>>;
  series: Array<{ dataKey: string; name: string; colorLight: string; colorDark: string }>;
  onBarClick?: (entry: Record<string, string | number>) => void;
}) {
  const { theme } = useTheme();
  const { formatFromInr, convertFromInr } = useCurrency();
  const isDark = theme === "dark";

  const convertedData = data.map((row) => {
    const out: Record<string, string | number> = { ...row };
    for (const s of series) {
      const val = Number(row[s.dataKey] ?? 0);
      out[s.dataKey] = convertFromInr(val) ?? val;
    }
    return out;
  });

  const gridColor = isDark ? "#383838" : "#e2e8f0";
  const tickColor = isDark ? "#A3A3A3" : "#64748b";

  return (
    <div className="app-card p-5">
      <h3 className="mb-4 text-sm font-semibold text-slate-900 dark:text-[#FAFAFA]">
        {title}
      </h3>
      {convertedData.length === 0 ? (
        <div className="flex h-56 items-center justify-center text-xs text-slate-500 dark:text-[#A3A3A3]">
          No financial records available for chart.
        </div>
      ) : (
        <div className="h-64 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              data={convertedData}
              margin={{ top: 8, right: 12, left: 0, bottom: 8 }}
              onClick={(state) => {
                if (onBarClick && state && typeof state.activeTooltipIndex === "number") {
                  const row = data[state.activeTooltipIndex];
                  if (row) onBarClick(row);
                }
              }}
            >
              <CartesianGrid strokeDasharray="3 3" stroke={gridColor} />
              <XAxis dataKey="name" tick={{ fill: tickColor, fontSize: 11 }} />
              <YAxis tick={{ fill: tickColor, fontSize: 11 }} />
              <Tooltip
                contentStyle={{
                  backgroundColor: isDark ? "#262626" : "#ffffff",
                  borderColor: isDark ? "#383838" : "#e2e8f0",
                  color: isDark ? "#FAFAFA" : "#0f172a",
                  fontSize: "12px",
                }}
                formatter={(val, name, props) => {
                  const rawKey = String(props?.dataKey || "");
                  const origRow = data.find((d) => d.name === props?.payload?.name);
                  const origInr = origRow ? Number(origRow[rawKey] ?? 0) : Number(val ?? 0);
                  return [formatFromInr(origInr), String(name)];
                }}
              />
              <Legend wrapperStyle={{ fontSize: "12px" }} />
              {series.map((s) => (
                <Bar
                  key={s.dataKey}
                  dataKey={s.dataKey}
                  name={s.name}
                  fill={isDark ? s.colorDark : s.colorLight}
                  radius={[4, 4, 0, 0]}
                />
              ))}
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}

export function SimplePieChart({
  title,
  data,
  isMonetary = true,
}: {
  title: string;
  data: Array<{ name: string; value: number; color: string }>;
  isMonetary?: boolean;
}) {
  const { theme } = useTheme();
  const { formatFromInr, convertFromInr } = useCurrency();
  const isDark = theme === "dark";

  const chartData = data
    .filter((d) => d.value > 0)
    .map((d) => ({
      ...d,
      displayValue: isMonetary ? (convertFromInr(d.value) ?? d.value) : d.value,
      origInr: d.value,
    }));

  return (
    <div className="app-card p-5">
      <h3 className="mb-4 text-sm font-semibold text-slate-900 dark:text-[#FAFAFA]">
        {title}
      </h3>
      {chartData.length === 0 ? (
        <div className="flex h-56 items-center justify-center text-xs text-slate-500 dark:text-[#A3A3A3]">
          No data available yet.
        </div>
      ) : (
        <div className="h-64 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <PieChart>
              <Pie
                data={chartData}
                dataKey="displayValue"
                nameKey="name"
                cx="50%"
                cy="50%"
                outerRadius={80}
                innerRadius={44}
                paddingAngle={2}
              >
                {chartData.map((entry, idx) => (
                  <Cell key={idx} fill={entry.color} />
                ))}
              </Pie>
              <Tooltip
                contentStyle={{
                  backgroundColor: isDark ? "#262626" : "#ffffff",
                  borderColor: isDark ? "#383838" : "#e2e8f0",
                  color: isDark ? "#FAFAFA" : "#0f172a",
                  fontSize: "12px",
                }}
                formatter={(val, name, props) => {
                  if (!isMonetary) return [`${val}`, String(name)];
                  const orig = props?.payload?.origInr ?? val;
                  return [formatFromInr(Number(orig)), String(name)];
                }}
              />
              <Legend wrapperStyle={{ fontSize: "12px" }} />
            </PieChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}
