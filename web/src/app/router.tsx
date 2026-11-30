// 用 hash 路由：App 的页面由 MyGo 的文件服务给，不认识前端路由的路径。
import { createHashRouter, Navigate } from "react-router";
import { Empty, Page } from "@/components/layout";
import { BrowserWindow } from "@/browser/BrowserWindow";
import { ResumeLabView, VoiceLabView } from "@/labs/LabViews";
import { Inbox } from "@/pages/Inbox";
import { Profile } from "@/pages/profile/Profile";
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
      { path: "settings/:section?", element: <Settings /> },
      { path: "profile/:tab?/:id?", element: <Profile /> },
      { path: "resume", element: <ResumeLabView /> },
      { path: "interviews", element: <VoiceLabView /> },
      { path: "*", element: <NotYet /> },
    ],
  },
]);
