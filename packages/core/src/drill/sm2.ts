/**
 * SM-2 间隔重复（DESIGN §9）。
 *
 * 刻意自己写这 50 行而不是引一个库：SM-2 本身就这么大，
 * 而引进来的库会带着自己的存储假设，把「错题来源加权」这件事挡在门外。
 */

export interface ReviewState {
  easeFactor: number;
  intervalDays: number;
  repetitions: number;
}

export const INITIAL: ReviewState = { easeFactor: 2.5, intervalDays: 0, repetitions: 0 };

/** 0–5。<3 算没答上来，要重来。 */
export type Grade = 0 | 1 | 2 | 3 | 4 | 5;

/**
 * 错题来源的权重。
 *
 * 真实面试答错 > 模拟面试答错 > 日常刷题答错。
 * 理由很实在：真实面试里答错的题，是有人真的拿它筛过你。
 * 日常刷题错一道，可能只是那天状态不好。
 *
 * 权重作用在间隔上：来源越重，重复得越密。
 */
export const ORIGIN_WEIGHT: Record<string, number> = {
  real_interview: 0.6, // 间隔打六折 —— 更快再见到它
  mock_interview: 0.8,
  drill: 1.0,
  claim_derived: 0.7, // 从自己主张长出来的题，答不上来直接关系到简历
};

/**
 * 招聘类型对复习节奏的影响。
 *
 * 同一道 MySQL 索引题，实习面问「有没有听说过」，社招面问「你们线上
 * 那张表为什么用这个索引、换成另一个会怎样」。答到什么程度算过，
 * 三档不是同一条线，所以重复的密度也不该一样。
 */
export const SEEKING_WEIGHT: Record<string, number> = {
  实习: 1.25, // 面得浅，间隔可以松
  校招: 1.0,
  社招: 0.85, // 追问更深，重复得更密
};

/** 初始熟练度。社招起点低一点 = 间隔涨得慢一点 */
export const SEEKING_EASE: Record<string, number> = {
  实习: 2.6,
  校招: 2.5,
  社招: 2.35,
};

export function initialState(seeking?: string): ReviewState {
  return { ...INITIAL, easeFactor: SEEKING_EASE[seeking ?? ''] ?? INITIAL.easeFactor };
}

/**
 * 两个权重叠乘的下限。
 *
 * real_interview(0.6) × 社招(0.85) = 0.51，再算上短间隔本身，
 * 一道题会变成几乎每天都来。那正是这个文件开头警告过的结局：
 * 难题以近乎每天的频率出现，最后你会关掉整个功能。
 * 所以叠乘的结果夹在这里 —— 加权是为了排序，不是为了轰炸。
 */
const MIN_COMBINED_WEIGHT = 0.5;

export function nextReview(
  state: ReviewState,
  grade: Grade,
  origin = 'drill',
  seeking?: string,
): ReviewState & { dueInDays: number } {
  let { easeFactor, intervalDays, repetitions } = state;

  if (grade < 3) {
    // 没答上来：重复次数归零，明天再见。
    // 不把 easeFactor 也归零 —— 一次失手不该抹掉这道题长期的难度画像。
    repetitions = 0;
    intervalDays = 1;
  } else {
    repetitions += 1;
    intervalDays = repetitions === 1 ? 1 : repetitions === 2 ? 6 : Math.round(intervalDays * easeFactor);
  }

  easeFactor = Math.max(
    1.3, // SM-2 的下限。再低会让难题以近乎每天的频率出现，最后你会关掉整个功能
    easeFactor + (0.1 - (5 - grade) * (0.08 + (5 - grade) * 0.02)),
  );

  const weight = Math.max(
    MIN_COMBINED_WEIGHT,
    (ORIGIN_WEIGHT[origin] ?? 1) * (SEEKING_WEIGHT[seeking ?? ''] ?? 1),
  );
  const dueInDays = Math.max(1, Math.round(intervalDays * weight));
  return { easeFactor, intervalDays, repetitions, dueInDays };
}

export function addDays(from: Date, days: number): string {
  return new Date(from.getTime() + days * 86_400_000).toISOString();
}
