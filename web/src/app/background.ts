// 后台状态（第 6 步 O 的 tasks.Status）：离线、全部暂停、哪些平台暂停了、在跑什么。后端状态一变就发 background:status。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { Background, events } from "@/mygo";

export function useBackground() {
  const client = useQueryClient();
  const status = useQuery({
    queryKey: ["background"],
    queryFn: () => Background.status(),
  });
  useEffect(
    () =>
      events.backgroundStatus.on((s) => client.setQueryData(["background"], s)),
    [client],
  );
  return status.data;
}
