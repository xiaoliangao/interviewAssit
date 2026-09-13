-- 首轮闸门（DESIGN §4.4）
--
-- 一个平台的第一次采集是**最容易出事**的一次：城市码对不对、matcher 认不认得
-- 这版响应、风控会不会直接弹、拿回来的岗位是不是你想要的 —— 全是未验证的。
-- 而如果第一次就按正常节奏跑，你要么一次拿回 200 条垃圾，要么一次就被标记。
--
-- 所以：第一次只允许开一页、只收一条，看完了由人放行。
--
-- 放行**只能由人做**，不能「成功一次就自动解」—— 那样它就只是个计数器，
-- 而闸门的全部意义是「在开大水龙头之前，你真的看了一眼流出来的是什么」。
ALTER TABLE platform_safety_state ADD COLUMN first_run_cleared_at   TEXT;
ALTER TABLE platform_safety_state ADD COLUMN first_run_cleared_note TEXT;
