// BOSS 直聘的城市、行业、公司规模、职位类别（boss.json 由 scripts/boss-taxonomy.py 从 BOSS 公开的选项表生成）。
// 目标页照 BOSS 的叫法选，采集回来的岗位用的也是这套词；城市和采集用的 city_codes.json 是同一张表。
import type { OptionGroup, OptionTree } from "@/components/option-picker";
import data from "./boss.json";

export const bossCities: OptionGroup[] = data.cities;
export const bossIndustries: OptionGroup[] = data.industries;
export const bossScales: string[] = data.scales;
export const bossPositions: OptionTree[] = data.positions;

// 硬性排除的常用项（BOSS 没有这张表），可以自己加
export const commonExcludes = ["外包", "驻场", "劳务派遣", "大小周", "单休", "996", "销售性质"];
