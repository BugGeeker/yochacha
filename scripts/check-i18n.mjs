import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import ts from "typescript";

const web = createRequire(new URL("../apps/web/package.json", import.meta.url));
const { parse } = web("vue/compiler-sfc");
const read = (path) => readFileSync(path, "utf8");
const file = "apps/web/src/messages.json";
const source = read(file);
const messages = JSON.parse(source);
const errors = new Set();
const han = /\p{Script=Han}/u;
const slots = (s) => (s.match(/\{\w+\}/g) ?? []).sort().join(",");
const locales = ["zh-TW", "en-US", "ja-JP", "ko-KR"];
// JSON.parse silently discards duplicate keys.
const entries = ts.parseJsonText(file, source).statements[0].expression
  .properties;
if (entries.length !== Object.keys(messages).length)
  errors.add(file + " 存在重复键");
for (const [key, translations] of Object.entries(messages)) {
  if (
    !key ||
    key !== key.trim().replace(/\s+/g, " ") ||
    !Array.isArray(translations) ||
    translations.length !== locales.length
  ) {
    errors.add(file + " 无效的翻译行 " + key);
    continue;
  }
  translations.forEach((text, i) => {
    if (
      typeof text !== "string" ||
      !text.trim() ||
      text !== text.trim() ||
      slots(text) !== slots(key)
    )
      errors.add(locales[i] + " 译文为空、首尾空白或变量不匹配 " + key);
    else if (
      (i === 1 || i === 3) &&
      han.test(text) &&
      !["简体中文", "繁體中文", "日本語", "Yochacha 私匣"].includes(key)
    )
      errors.add(locales[i] + " 含未翻译的汉字 " + key);
  });
}
function check(key, where) {
  const id = key.trim().replace(/\s+/g, " ");
  if (!Object.hasOwn(messages, id)) errors.add(where + " 缺少翻译 " + id);
}
// Follow only branches that produce visible text. Comparisons, event handlers
// and arguments to $t may legitimately contain Chinese keys.
function visibleText(expr, where) {
  if (ts.isParenthesizedExpression(expr)) visibleText(expr.expression, where);
  else if (ts.isConditionalExpression(expr)) {
    visibleText(expr.whenTrue, where);
    visibleText(expr.whenFalse, where);
  } else if (
    ts.isBinaryExpression(expr) &&
    ["+", "||", "??"].includes(expr.operatorToken.getText())
  ) {
    visibleText(expr.left, where);
    visibleText(expr.right, where);
  } else if (
    (ts.isStringLiteralLike(expr) && han.test(expr.text)) ||
    (ts.isTemplateExpression(expr) &&
      [expr.head, ...expr.templateSpans.map((s) => s.literal)].some((s) =>
        han.test(s.text),
      ))
  )
    errors.add(where + " 模板直接显示中文 " + expr.getText());
}
function script(code, path, line = 1, visible = false) {
  const source = ts.createSourceFile(
    path,
    code,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const statement = source.statements[0];
  if (visible && statement && ts.isExpressionStatement(statement))
    visibleText(statement.expression, path + ":" + line);
  function visit(n) {
    if (ts.isStringLiteralLike(n)) {
      const call =
        ts.isCallExpression(n.parent) &&
        n.parent.arguments[0] === n &&
        ["$t", "translate", "t"].includes(n.parent.expression.getText(source));
      if (
        call ||
        (han.test(n.text) &&
          !(
            ts.isCallExpression(n.parent) &&
            n.parent.expression.getText(source).endsWith(".startsWith")
          ))
      ) {
        const where =
          path +
          ":" +
          (line + source.getLineAndCharacterOfPosition(n.getStart()).line);
        check(n.text, where);
        if (call && slots(n.text)) {
          const params = n.parent.arguments[1];
          if (!params) errors.add(where + " 未传入翻译变量 " + n.text);
          else if (
            ts.isObjectLiteralExpression(params) &&
            !params.properties.some(ts.isSpreadAssignment)
          ) {
            const names = params.properties.map((p) => p.name?.text);
            for (const [, name] of n.text.matchAll(/\{(\w+)\}/g))
              if (!names.includes(name))
                errors.add(where + " 缺少翻译变量 " + name);
          }
        }
      }
    }
    ts.forEachChild(n, visit);
  }
  visit(source);
}
function template(node, path) {
  const where = path + ":" + node.loc.start.line;
  if (node.type === 2 && han.test(node.content))
    errors.add(where + " 模板直接显示中文 " + node.content);
  if (node.type === 5)
    script(node.content.content, path, node.loc.start.line, true);
  for (const prop of node.props ?? []) {
    if (prop.value && han.test(prop.value.content))
      errors.add(where + " 属性直接使用中文 " + prop.name);
    if (
      prop.exp &&
      (han.test(prop.exp.content) || prop.exp.content.includes("$t("))
    )
      script(
        prop.exp.content,
        path,
        prop.loc.start.line,
        prop.name === "bind" &&
          [
            "title",
            "aria-label",
            "alt",
            "placeholder",
            "label",
            "text",
          ].includes(prop.arg?.content),
      );
  }
  for (const child of node.children ?? []) template(child, path);
}
for (const dir of [
  "apps/web/src",
  "packages/ui/src",
  "packages/hooks/src",
  "apps/api/src",
  "apps/api/migrations",
]) {
  for (const name of readdirSync(dir, { recursive: true })) {
    if (
      !/\.(vue|ts|rs|sql)$/.test(name) ||
      /\.test\.ts$|_tests\.rs$/.test(name)
    )
      continue;
    const path = dir + "/" + name,
      code = read(path);
    if (name.endsWith(".vue")) {
      const { descriptor, errors: syntax } = parse(code, { filename: path });
      if (syntax.length) throw syntax[0];
      for (const block of [descriptor.script, descriptor.scriptSetup])
        if (block) script(block.content, path, block.loc.start.line);
      if (descriptor.template) template(descriptor.template.ast, path);
    } else if (name.endsWith(".ts")) {
      script(code, path);
    } else {
      // Check system literals, including error and notice keys stored by SQL.
      if (/^(openapi|db\/migrations)\.rs$/.test(name)) continue;
      for (const [i, line] of code
        .split("#[cfg(test)]\nmod tests")[0]
        .split("\n")
        .entries()) {
        if (!han.test(line) || /^\s*(\/\/|--)/.test(line)) continue;
        for (const [, key] of line.matchAll(
          /(?:error|notice)\s*=\s*'([^']+)'/g,
        ))
          if (han.test(key)) check(key, path + ":" + (i + 1));
        if (
          /^(bootstrap\/|bin\/)/.test(name) ||
          line.includes("std::io::Error::other")
        )
          continue;
        for (const [, key] of line
          .split("tracing::")[0]
          .matchAll(/"([^"\n]+)"/g))
          if (han.test(key) && !key.includes("'"))
            check(key, path + ":" + (i + 1));
      }
    }
  }
}
if (errors.size) {
  console.error([...errors].join("\n"));
  process.exitCode = 1;
} else console.log("五语文案检查通过，共 " + entries.length + " 条");
