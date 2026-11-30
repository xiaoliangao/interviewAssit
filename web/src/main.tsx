import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./index.css";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router";
import { router } from "./app/router";
import { initTheme } from "./app/theme";
import { events } from "./mygo";

// App 的主窗口带 ?vibrancy 打开：侧栏透出系统材质。普通浏览器里照常画底色。
if (new URLSearchParams(location.search).has("vibrancy")) {
  document.documentElement.dataset.vibrancy = "";
}

// 数据由后端的 data:changed 事件通知失效再取，不轮询。
const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: Infinity, refetchOnWindowFocus: false, retry: false } },
});

// 后端说哪张表变了，就让依赖那张表的查询重取：查询用 meta.tables 声明依赖哪些表，没声明的按查询键第一项算。
// 普通浏览器里没有 App 的事件通道，订阅失败就算了。
try {
  events.dataChanged.on((change) => {
    void queryClient.invalidateQueries({
      predicate: (query) => {
        const tables = (query.meta?.tables as string[] | undefined) ?? [String(query.queryKey[0])];
        return tables.includes(change.table);
      },
    });
  });
} catch {}

// 先读出外观设置再画，打开时不闪默认主题
void initTheme().then(() => {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </StrictMode>,
  );
});
