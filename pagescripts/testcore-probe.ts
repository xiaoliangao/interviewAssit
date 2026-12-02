import { bind } from "mygo-runtime";

// 正式 App 不再绑定 Greeter；这里直接用生成代码同一个 bind，只打测试核心的专用路由（MYGO-12）
const greet = bind<[string], string>("Greeter.Greet", (name: string) => [name]);

async function checkBinding() {
  await greet("测试").then(
    () => { throw new Error("没有测试桥接时，绑定调用意外成功"); },
    (error: Error) => {
      if (!error.message.includes("runtime not found")) throw error;
    },
  );

  Object.defineProperty(globalThis, "mygo", {value: {
    async callWith(method: string, args: unknown[], options?: {signal?: AbortSignal}) {
      const response = await fetch("/__cv_test/bind", {
        method: "POST",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify({method, args}),
        signal: options?.signal,
      });
      if (!response.ok) throw new Error(await response.text());
      return response.json();
    },
  }});
  const greeting = await greet("测试");
  if (greeting !== "Hello, 测试! This message comes from Go.") throw new Error(greeting);
  return greeting;
}

const result = document.querySelector("#result")!;
checkBinding().then(
  greeting => { result.textContent = `MYGO-12 PASS ${greeting}`; },
  error => { result.textContent = `MYGO-12 FAIL ${error}`; },
);
