// 面试页（原型 r8/interview-brief、r4/review）：左边近期安排（真实面试、笔试和测评）与模拟记录，
// 右边是选中那场的备面简报或模拟复盘；模拟面试本身占满整页。
// 路由：/interviews、/interviews/brief/:applicationId（?interview= 指定哪一轮）、/interviews/review/:id、/interviews/mock/:id。
import { type ComponentType, lazy, Suspense, useState } from "react";
import { Route, Routes, useMatch, useNavigate, useParams, useSearchParams } from "react-router";
import { Avatar, Empty, GroupLabel, ListDetail, Page, Row, SearchBox } from "@/components/layout";
import { Button } from "@/components/ui/button";
import type { ScheduleItem } from "@/mygo";
import { message } from "@/pages/profile/catalog";
import { cn } from "@/lib/utils";
import { day, ended, minutes, type MockRecord, roundLabel, useMocks, useUpcoming } from "./api";
import { BriefView } from "./Brief";
import { ReviewView } from "./Review";
import { StartSheet } from "./StartSheet";

// 模拟面试页（文字、语音）在 Mock.tsx：id 为 0 表示新开一场语音，方式和投递从地址的查询参数读
const mockModules = import.meta.glob<{ MockPage: ComponentType<{ id: number }> }>("./Mock.tsx");
function NoMock(_: { id: number }) {
  return <Empty>此页面尚未开发</Empty>;
}
const MockPage = lazy(async (): Promise<{ default: ComponentType<{ id: number }> }> => {
  const load = mockModules["./Mock.tsx"];
  if (!load) return { default: NoMock };
  const m = await load();
  return { default: m.MockPage };
});

export function Interviews() {
  return (
    <Routes>
      <Route path="mock/:id" element={<MockRoute />} />
      <Route path="*" element={<Home />} />
    </Routes>
  );
}

function MockRoute() {
  const { id } = useParams();
  return (
    <Suspense fallback={<Page>{null}</Page>}>
      <MockPage id={id === "new" ? 0 : Number(id)} />
    </Suspense>
  );
}

function Home() {
  const navigate = useNavigate();
  const [search] = useSearchParams();
  const brief = useMatch("/interviews/brief/:applicationId");
  const review = useMatch("/interviews/review/:id");
  const [query, setQuery] = useState("");
  const [starting, setStarting] = useState(false);
  const upcoming = useUpcoming();
  const mocks = useMocks();

  const q = query.trim();
  const match = (...texts: (string | undefined)[]) => !q || texts.some((t) => t?.includes(q));
  const items = (upcoming.data ?? [])
    .filter((i) => match(i.company, i.job_title, i.round))
    .sort((a, b) => a.starts_at - b.starts_at);
  const records = (mocks.data ?? [])
    .filter((m) => match(m.company, m.job_title))
    .sort((a, b) => b.started_at - a.started_at);

  // 选中：地址里指定的；两栏时没指定就选第一场近期安排
  const briefApp = brief?.params.applicationId ? Number(brief.params.applicationId) : undefined;
  const reviewID = review?.params.id ? Number(review.params.id) : undefined;
  const wanted = Number(search.get("interview")) || undefined;
  const fallback =
    !briefApp && !reviewID
      ? (items.find((i) => i.application_id && !ended(i)) ?? items.find((i) => i.application_id))
      : undefined;
  const selectedItem: ScheduleItem | undefined = briefApp
    ? (items.find((i) => i.id === wanted) ?? items.find((i) => i.application_id === briefApp))
    : fallback;
  const selectedApp = briefApp ?? fallback?.application_id;
  const selectedRecord: MockRecord | undefined = reviewID ? records.find((m) => m.id === reviewID) : undefined;

  const openItem = (i: ScheduleItem) =>
    i.application_id && navigate(`/interviews/brief/${i.application_id}?interview=${i.id}`);

  const loading = upcoming.isPending || mocks.isPending;
  const failed = upcoming.error ?? mocks.error;

  return (
    <>
      <ListDetail
        hasSelection={!!briefApp || !!reviewID}
        onBack={() => navigate("/interviews")}
        listToolbar={<SearchBox value={query} onChange={setQuery} />}
        list={
          items.length === 0 && records.length === 0 ? (
            <Empty>{loading ? "" : failed ? message(failed) : "没有面试"}</Empty>
          ) : (
            <>
              {items.length > 0 && (
                <div className="[&>div:first-child]:pt-2">
                  <GroupLabel count={items.length}>近期安排</GroupLabel>
                  {items.map((i) => (
                    <Row
                      key={i.id}
                      selected={!reviewID && selectedItem?.id === i.id}
                      onClick={() => openItem(i)}
                      lead={<Avatar>{(i.company ?? "").slice(0, 1)}</Avatar>}
                      title={i.job_title || i.company || roundLabel(i)}
                      sub={[i.company, roundLabel(i)].filter(Boolean).join(" · ")}
                      meta={day(i.starts_at)}
                    />
                  ))}
                </div>
              )}
              {records.length > 0 && (
                <div className={cn(items.length === 0 && "[&>div:first-child]:pt-2")}>
                  <GroupLabel count={records.length}>模拟记录</GroupLabel>
                  {records.map((m) => (
                    <Row
                      key={m.id}
                      selected={m.id === reviewID}
                      onClick={() => navigate(`/interviews/review/${m.id}`)}
                      lead={<Avatar>{(m.company ?? "主").slice(0, 1)}</Avatar>}
                      title={m.job_title || "主简历"}
                      sub={[minutes(m), m.questions ? `${m.questions} 题` : ""].filter(Boolean).join(" · ")}
                      meta={day(m.started_at)}
                    />
                  ))}
                </div>
              )}
            </>
          )
        }
        detailToolbar={
          <Button variant="primary" className="no-drag" onClick={() => setStarting(true)}>
            {reviewID ? "再次练习" : "开始模拟面试"}
          </Button>
        }
        detail={
          reviewID ? (
            <ReviewView key={reviewID} id={reviewID} record={selectedRecord} />
          ) : selectedApp ? (
            <BriefView key={`${selectedApp}:${selectedItem?.id ?? 0}`} applicationId={selectedApp} item={selectedItem} />
          ) : (
            <Empty>{loading ? "" : "未选择面试"}</Empty>
          )
        }
      />
      <StartSheet
        open={starting}
        onOpenChange={setStarting}
        applicationId={reviewID ? selectedRecord?.application_id : selectedApp}
      />
    </>
  );
}
