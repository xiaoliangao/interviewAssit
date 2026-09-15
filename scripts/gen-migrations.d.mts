/**
 * 给 gen-migrations.mjs 的类型声明。
 *
 * 这个脚本本身刻意是 .mjs：它在构建之前跑，不能依赖编译产物。
 * 但 tests/migrations.test.ts 要 import 它（防漂移的那条测试），
 * 所以单独给一个 .d.mts，而不是给整个 tests 打开 allowJs ——
 * 打开的话构建脚本会跟着一起被类型检查，那不是这条 tsconfig 该管的事。
 */
export declare function render(): string;
