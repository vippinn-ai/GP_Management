import {
  Activity, Boxes, ChartColumn, ContactRound, LayoutDashboard, Monitor,
  Percent, ReceiptText, Settings, UsersRound, Utensils
} from "lucide-react";
import type { TabId } from "../types";

const icons = {
  pos: Monitor, dashboard: LayoutDashboard, sale: Utensils, inventory: Boxes,
  bills: ReceiptText, reports: ChartColumn, customers: ContactRound,
  activity: Activity, settings: Settings, taxation: Percent, users: UsersRound
};

export function NavigationIcon({ tab }: { tab: TabId }) {
  const Icon = icons[tab];
  return <Icon aria-hidden="true" size={17} strokeWidth={1.8} />;
}
