// 用 hash 路由：App 的页面由 MyGo 的文件服务给，不认识前端路由的路径。
import { createHashRouter, Navigate } from "react-router";
import { Empty, Page } from "@/components/layout";
import { BrowserWindow } from "@/browser/BrowserWindow";
import { Ability } from "@/pages/ability/Ability";
import { Agenda } from "@/pages/agenda/Agenda";
import { Applications } from "@/pages/applications/Applications";
import { Interviews } from "@/pages/interviews/Interviews";
import { Library } from "@/pages/library/Library";
import { Offers } from "@/pages/offers/Offers";
import { Progress } from "@/pages/progress/Progress";
import { Inbox } from "@/pages/Inbox";
import { Jobs } from "@/pages/jobs/Jobs";
import { Profile } from "@/pages/profile/Profile";
import { Resume } from "@/pages/resume/Resume";
import { Settings } from "@/pages/settings/Settings";
import { Shell } from "./Shell";

function NotYet() {
  return (
    <Page>
      <Empty>此页面尚未开发</Empty>
    </Page>
  );
}

export const router = createHashRouter([
  // 浏览器窗口里 App 自己的那一层：不带主窗口的侧栏和助手
  { path: "/browser", element: <BrowserWindow /> },
  {
    path: "/",
    element: <Shell />,
    children: [
      { index: true, element: <Navigate to="/inbox" replace /> },
      { path: "inbox/:id?", element: <Inbox /> },
      { path: "jobs/:id?", element: <Jobs /> },
      { path: "applications/:id?", element: <Applications /> },
      { path: "settings/:section?", element: <Settings /> },
      { path: "profile/:tab?/:id?", element: <Profile /> },
      { path: "resume/:id?", element: <Resume /> },
      { path: "interviews/*", element: <Interviews /> },
      { path: "ability/:id?", element: <Ability /> },
      { path: "agenda", element: <Agenda /> },
      { path: "progress", element: <Progress /> },
      { path: "offers", element: <Offers /> },
      { path: "library/*", element: <Library /> },
      { path: "*", element: <NotYet /> },
    ],
  },
]);
