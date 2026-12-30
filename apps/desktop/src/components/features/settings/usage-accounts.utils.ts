import type { HarnessInstance } from "../../../../shared/accounts";
import {
  ANTIGRAVITY_QUOTA_GROUP_LABELS,
  ANTIGRAVITY_QUOTA_GROUPS,
  FORECAST_WINDOWS,
  type ForecastWindow,
  forecastOf,
  historyKey,
  type UsageForecastSettings,
  type UsageHistory,
} from "../../../../shared/usage-forecast";
import { formatTime } from "../../../lib/usage-forecast-text";

/**
 * When each window of one account may run out: "May run out around 4:10 PM",
 * by the forecast island's own rule and settings, so the two never disagree.
 *
 * Nothing for a window that lasts, or one that has run out already: its bar
 * says so. Antigravity meters two model groups apart; the one that runs out
 * first is named.
 */
export function forecastLines(
  instance: Pick<HarnessInstance, "id" | "harness">,
  history: UsageHistory | null,
  settings: UsageForecastSettings,
  now: number,
): Partial<Record<ForecastWindow, string>> {
  const lines: Partial<Record<ForecastWindow, string>> = {};
  if (!history || !settings.enabled) return lines;
  const groups =
    instance.harness === "antigravity" ? ANTIGRAVITY_QUOTA_GROUPS : [null];
  for (const window of FORECAST_WINDOWS) {
    const [first] = groups
      .flatMap((group) => {
        const key = historyKey(instance.harness, window, instance.id, group);
        const forecast = forecastOf(history[key] ?? [], window, now, settings);
        return forecast && forecast.exhaustAt > now
          ? [{ group, at: forecast.exhaustAt }]
          : [];
      })
      .sort((a, b) => a.at - b.at);
    if (!first) continue;
    const time = formatTime(first.at, now);
    lines[window] = first.group
      ? `${ANTIGRAVITY_QUOTA_GROUP_LABELS[first.group]} may run out around ${time}`
      : `May run out around ${time}`;
  }
  return lines;
}
