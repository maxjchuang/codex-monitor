#!/usr/bin/env node
/**
 * Render the plugin's transcript styles to a PNG so layout can be inspected.
 *
 * The real DSH shell is not scriptable from here, so this rebuilds the same DOM the
 * React components produce, using the CSS extracted verbatim from client.js and the
 * light-theme values of the same `--dsw-*` tokens the app defines. It is a layout
 * check, not a substitute for looking at the running app.
 *
 * Usage: node preview.mjs [out.png]
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'

const source = readFileSync(new URL('./client.js', import.meta.url), 'utf8')
const css = source.match(/const CSS = `([\s\S]*?)`\n/)[1]

// Reuse the renderer from client.js rather than reimplementing it here, so the
// preview cannot drift from what the app actually renders.
const mdLines = source.split('\n')
const mdStart = mdLines.findIndex((l) => l.includes('A small Markdown renderer for Codex transcripts')) - 1
const mdFn = mdLines.findIndex((l) => l.includes('function renderMarkdown(text, h, keyPrefix'))
const mdEnd = mdLines.findIndex((l, i) => i > mdFn && l.trim() === '}')
const mdBlock = mdLines.slice(mdStart, mdEnd + 1).join('\n').replace(/^ {4}/gm, '')
const nodeH = (type, props, ...children) => ({ type, props: props ?? {}, children: children.filter((c) => c != null) })
const renderMarkdown = new Function('h', `${mdBlock}\n;return renderMarkdown;`)(nodeH)

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** Render Markdown to an HTML string for the static preview. */
function mdToHtml(text) {
  const toHtml = (node) => {
    if (node == null) return ''
    if (typeof node === 'string') return esc(node)
    if (Array.isArray(node)) return node.map(toHtml).join('')
    const inner = (node.children ?? []).map(toHtml).join('')
    const t = node.type
    const cls = node.props?.className ? ` class="${node.props.className}"` : ''
    if (t === 'a') return `<a${cls} href="${esc(node.props.href)}">${inner}</a>`
    if (t === 'pre') return `<pre${cls}><code>${inner}</code></pre>`
    // 图片的地址在 props 里，不在 children 里，默认分支会漏掉 src。
    if (t === 'img') {
      const src = node.props?.src ?? ''
      const alt = esc(node.props?.alt ?? '')
      return `<img${cls} src="${esc(src)}" alt="${alt}">`
    }
    if (t === 'div') return `<div${cls}>${inner}</div>`
    return `<${t}${cls}>${inner}</${t}>`
  }
  // renderMarkdown 现在返回一个 .cxm-md 包裹节点（不是节点数组），直接拍平。
  return toHtml(renderMarkdown(text, nodeH, 'agent', () => {}))
}

// Token values resolved from the app's own design-platform.css / tokens.css, so the
// preview paints with the same colors, fonts and radii the running app does.
// Composite `font:` / `box-shadow:` shorthands stay verbatim: CSS resolves their inner vars.
const light = {
  "--dsw-elevation-stroke": "0 0 0 0.5px var(--dsw-elevation-stroke-color)",
  "--dsw-elevation-soft": "var(--dsw-elevation-stroke), 0 4px 16px 0 rgba(0, 0, 0, 0.03), 0 0 24px 0 rgba(0, 0, 0, 0.03)",
  "--dsw-elevation-stroke-color": "var(--dsw-alias-border-l4)",
  "--ds-ease-in-out": "cubic-bezier(.4, 0, .2, 1)",
  "--ds-font-family-code": "var(--dsh-font-family-code-default)",
  "--ds-transition-duration-slow": ".3s",
  "--dsh-composer-card-max-width": "780px",
  "--dsh-content-font-delta": "calc(var(--dsh-content-font-size, 14px) - 14px)",
  "--dsh-content-font-delta-secondary": "calc(var(--dsh-content-font-size-secondary) - 13px)",
  "--dsh-content-font-size": "14px",
  "--dsh-content-font-size-secondary": "min(calc(var(--dsh-content-font-size, 14px) - 1px), max(13px, calc(var(--dsh-content-font-size, 14px) - 2px)))",
  "--dsh-frame-chrome-top": "0px",
  "--dsh-frame-top-clearance": "0px",
  "--dsh-sidebar-label-gap": "6px",
  "--dsw-alias-bg-base": "rgb(255, 255, 255)",
  "--dsw-alias-bg-layer-1": "rgb(255, 255, 255)",
  "--dsw-alias-bg-layer-2": "rgb(255, 255, 255)",
  "--dsw-alias-bg-mask-1": "rgba(0, 0, 0, 0.24)",
  "--dsw-alias-bg-mask-2": "rgba(0, 0, 0, 0.12)",
  "--dsw-alias-bg-skeleton": "rgba(0, 0, 0, 0.04)",
  "--dsw-alias-border-l1": "rgba(0, 0, 0, 0.04)",
  "--dsw-alias-border-l2": "rgba(0, 0, 0, 0.1)",
  "--dsw-alias-border-l2-darkmode-thin": "rgba(0, 0, 0, 0.1)",
  "--dsw-alias-border-l3": "rgba(0, 0, 0, 0.12)",
  "--dsw-alias-border-l4": "rgba(0, 0, 0, 0.16)",
  "--dsw-alias-brand-primary": "rgb(15, 17, 21)",
  "--dsw-alias-button-info-fill": "rgb(65, 118, 230)",
  "--dsw-alias-button-info-hover": "rgb(122, 170, 255)",
  "--dsw-alias-button-primary-fill": "rgb(15, 17, 21)",
  "--dsw-alias-button-primary-hover": "rgb(67, 69, 74)",
  "--dsw-alias-card-fill": "rgb(250, 250, 250)",
  "--dsw-alias-card-fill-hover": "rgb(245, 245, 245)",
  "--dsw-alias-card-tile-fill": "color-mix(in srgb, var(--dsw-static-neutral-00) 50%, transparent)",
  "--dsw-alias-interactive-bg-hover": "rgba(38, 49, 72, 0.06)",
  "--dsw-alias-interactive-bg-hover-solid": "rgb(241, 243, 245)",
  "--dsw-alias-label-caption": "rgb(173, 178, 184)",
  "--dsw-alias-label-dimmed": "rgb(225, 229, 238)",
  "--dsw-alias-label-on-color": "rgb(255, 255, 255)",
  "--dsw-alias-label-primary": "rgb(15, 17, 21)",
  "--dsw-alias-label-primary-foreground": "rgb(255, 255, 255)",
  "--dsw-alias-label-quaternary": "rgb(173, 178, 184)",
  "--dsw-alias-label-secondary": "rgb(97, 102, 107)",
  "--dsw-alias-label-tertiary": "rgb(129, 133, 140)",
  "--dsw-alias-link": "rgb(65, 118, 230)",
  "--dsw-alias-markdown-code-block": "rgb(249, 250, 251)",
  "--dsw-alias-markdown-inline-code": "rgb(250, 250, 250)",
  "--dsw-alias-markdown-placeholder": "rgb(245, 246, 247)",
  "--dsw-alias-scrollbar-bg-l2": "rgb(229, 229, 229)",
  "--dsw-alias-state-business-primary": "rgb(65, 118, 230)",
  "--dsw-alias-state-business-tertiary": "rgb(228, 237, 253)",
  "--dsw-alias-state-error-primary": "rgb(236, 19, 19)",
  "--dsw-alias-state-idle-primary": "rgb(212, 212, 212)",
  "--dsw-alias-state-success-primary": "rgb(34, 197, 94)",
  "--dsw-alias-state-warn-label": "rgb(221, 134, 41)",
  "--dsw-alias-state-warn-primary": "rgb(245, 158, 11)",
  "--dsw-alias-state-warn-tertiary": "rgb(254, 245, 231)",
  "--dsw-focus-ring-color": "rgb(65, 118, 230)",
  "--dsw-focus-ring-width": "2px",
  "--dsw-font-family": "var(--dsh-font-family-text-default)",
  "--dsw-font-markdown-base": "var(--dsh-content-font-size, 14px) / calc(24px + var(--dsh-content-font-delta)) var(--dsw-font-family)",
  "--dsw-font-markdown-base-strong": "600 var(--dsh-content-font-size, 14px) / calc(24px + var(--dsh-content-font-delta)) var(--dsw-font-family)",
  "--dsw-font-markdown-code": "calc(12px + var(--dsh-code-font-delta)) / calc(19px + var(--dsh-code-font-delta)) var(--ds-font-family-code)",
  "--dsw-font-markdown-code-block": "var(--dsh-code-font-size, 11px) / calc(19px + var(--dsh-code-font-delta)) var(--ds-font-family-code)",
  "--dsw-font-markdown-code-block-small": "var(--dsh-code-font-size, 11px) / calc(16px + var(--dsh-code-font-delta)) var(--ds-font-family-code)",
  "--dsw-font-markdown-h1": "700 calc(21px + var(--dsh-content-font-delta)) / calc(30px + var(--dsh-content-font-delta)) var(--dsw-font-family)",
  "--dsw-font-markdown-h2": "700 calc(19px + var(--dsh-content-font-delta)) / calc(28px + var(--dsh-content-font-delta)) var(--dsw-font-family)",
  "--dsw-font-markdown-h3": "700 calc(18px + var(--dsh-content-font-delta)) / calc(26px + var(--dsh-content-font-delta)) var(--dsw-font-family)",
  "--dsw-font-markdown-h4": "600 var(--dsh-content-font-size, 14px) / calc(24px + var(--dsh-content-font-delta)) var(--dsw-font-family)",
  "--dsw-font-markdown-table": "var(--dsh-content-font-size-secondary, 13px)/calc(22px + var(--dsh-content-font-delta-secondary, 0px)) var(--dsw-font-family)",
  "--dsw-font-markdown-table-head": "500 var(--dsh-content-font-size-secondary, 13px)/calc(22px + var(--dsh-content-font-delta-secondary, 0px)) var(--dsw-font-family)",
  "--dsw-mask-blur": "none",
  "--dsw-radius-lg": "16px",
  "--dsw-radius-md": "12px",
  "--dsw-radius-panel": "28px",
  "--dsw-radius-sm": "8px",
  "--dsw-radius-xl": "20px",
  "--dsw-radius-xs": "4px",
  "--dsw-specific-bubble": "rgb(237, 243, 254)",
  "--dsw-specific-input-major": "rgb(255, 255, 255)",
  "--dsw-specific-selector": "rgb(245, 246, 247)",
  "--dsw-specific-sidebar-fill": "rgb(249, 250, 251)",
  "--dsw-static-deepseek-400": "rgb(122, 170, 255)",
  "--dsw-static-deepseek-500": "rgb(65, 118, 230)",
}

// Dark-theme counterparts; static colors are identical across themes by design.
const dark = {
  "--dsw-elevation-stroke": "0 0 0 0.5px var(--dsw-elevation-stroke-color)",
  "--dsw-elevation-soft": "var(--dsw-elevation-stroke), 0 4px 16px 0 rgba(0, 0, 0, 0.03), 0 0 24px 0 rgba(0, 0, 0, 0.03)",
  "--dsw-elevation-stroke-color": "var(--dsw-alias-border-l4)",
  "--ds-ease-in-out": "cubic-bezier(.4, 0, .2, 1)",
  "--ds-font-family-code": "var(--dsh-font-family-code-default)",
  "--ds-transition-duration-slow": ".3s",
  "--dsh-composer-card-max-width": "780px",
  "--dsh-content-font-delta": "calc(var(--dsh-content-font-size, 14px) - 14px)",
  "--dsh-content-font-delta-secondary": "calc(var(--dsh-content-font-size-secondary) - 13px)",
  "--dsh-content-font-size": "14px",
  "--dsh-content-font-size-secondary": "min(calc(var(--dsh-content-font-size, 14px) - 1px), max(13px, calc(var(--dsh-content-font-size, 14px) - 2px)))",
  "--dsh-frame-chrome-top": "0px",
  "--dsh-frame-top-clearance": "0px",
  "--dsh-sidebar-label-gap": "6px",
  "--dsw-alias-bg-base": "rgb(21, 21, 23)",
  "--dsw-alias-bg-layer-1": "rgb(35, 35, 36)",
  "--dsw-alias-bg-layer-2": "rgb(44, 44, 46)",
  "--dsw-alias-bg-mask-1": "rgba(0, 0, 0, 0.5)",
  "--dsw-alias-bg-mask-2": "rgba(0, 0, 0, 0.2)",
  "--dsw-alias-bg-skeleton": "rgba(255, 255, 255, 0.08)",
  "--dsw-alias-border-l1": "rgba(255, 255, 255, 0.06)",
  "--dsw-alias-border-l2": "rgba(255, 255, 255, 0.12)",
  "--dsw-alias-border-l2-darkmode-thin": "rgba(255, 255, 255, 0.06)",
  "--dsw-alias-border-l3": "rgba(255, 255, 255, 0.16)",
  "--dsw-alias-border-l4": "rgba(255, 255, 255, 0.2)",
  "--dsw-alias-brand-primary": "rgb(249, 250, 251)",
  "--dsw-alias-button-info-fill": "rgb(122, 170, 255)",
  "--dsw-alias-button-info-hover": "rgb(65, 118, 230)",
  "--dsw-alias-button-primary-fill": "rgb(249, 250, 251)",
  "--dsw-alias-button-primary-hover": "rgb(235, 238, 242)",
  "--dsw-alias-card-fill": "rgb(33, 33, 35)",
  "--dsw-alias-card-fill-hover": "rgb(41, 41, 41)",
  "--dsw-alias-card-tile-fill": "color-mix(in srgb, var(--dsw-static-neutral-00) 5%, transparent)",
  "--dsw-alias-interactive-bg-hover": "rgba(255, 255, 255, 0.08)",
  "--dsw-alias-interactive-bg-hover-solid": "rgb(53, 54, 56)",
  "--dsw-alias-label-caption": "rgb(129, 133, 140)",
  "--dsw-alias-label-dimmed": "rgb(67, 69, 74)",
  "--dsw-alias-label-on-color": "rgb(255, 255, 255)",
  "--dsw-alias-label-primary": "rgb(249, 250, 251)",
  "--dsw-alias-label-primary-foreground": "rgb(15, 17, 21)",
  "--dsw-alias-label-quaternary": "rgb(173, 178, 184)",
  "--dsw-alias-label-secondary": "rgb(207, 211, 214)",
  "--dsw-alias-label-tertiary": "rgb(173, 178, 184)",
  "--dsw-alias-link": "rgb(122, 170, 255)",
  "--dsw-alias-markdown-code-block": "rgb(27, 27, 28)",
  "--dsw-alias-markdown-inline-code": "rgb(41, 41, 41)",
  "--dsw-alias-markdown-placeholder": "rgb(44, 44, 46)",
  "--dsw-alias-scrollbar-bg-l2": "rgb(84, 85, 87)",
  "--dsw-alias-state-business-primary": "rgb(122, 170, 255)",
  "--dsw-alias-state-business-tertiary": "rgb(52, 65, 91)",
  "--dsw-alias-state-error-primary": "rgb(242, 90, 90)",
  "--dsw-alias-state-idle-primary": "rgb(84, 85, 87)",
  "--dsw-alias-state-success-primary": "rgb(34, 197, 94)",
  "--dsw-alias-state-warn-label": "rgb(221, 134, 41)",
  "--dsw-alias-state-warn-primary": "rgb(245, 158, 11)",
  "--dsw-alias-state-warn-tertiary": "rgb(39, 36, 31)",
  "--dsw-focus-ring-color": "rgb(65, 118, 230)",
  "--dsw-focus-ring-width": "2px",
  "--dsw-font-family": "var(--dsh-font-family-text-default)",
  "--dsw-font-markdown-base": "var(--dsh-content-font-size, 14px) / calc(24px + var(--dsh-content-font-delta)) var(--dsw-font-family)",
  "--dsw-font-markdown-base-strong": "600 var(--dsh-content-font-size, 14px) / calc(24px + var(--dsh-content-font-delta)) var(--dsw-font-family)",
  "--dsw-font-markdown-code": "calc(12px + var(--dsh-code-font-delta)) / calc(19px + var(--dsh-code-font-delta)) var(--ds-font-family-code)",
  "--dsw-font-markdown-code-block": "var(--dsh-code-font-size, 11px) / calc(19px + var(--dsh-code-font-delta)) var(--ds-font-family-code)",
  "--dsw-font-markdown-code-block-small": "var(--dsh-code-font-size, 11px) / calc(16px + var(--dsh-code-font-delta)) var(--ds-font-family-code)",
  "--dsw-font-markdown-h1": "700 calc(21px + var(--dsh-content-font-delta)) / calc(30px + var(--dsh-content-font-delta)) var(--dsw-font-family)",
  "--dsw-font-markdown-h2": "700 calc(19px + var(--dsh-content-font-delta)) / calc(28px + var(--dsh-content-font-delta)) var(--dsw-font-family)",
  "--dsw-font-markdown-h3": "700 calc(18px + var(--dsh-content-font-delta)) / calc(26px + var(--dsh-content-font-delta)) var(--dsw-font-family)",
  "--dsw-font-markdown-h4": "600 var(--dsh-content-font-size, 14px) / calc(24px + var(--dsh-content-font-delta)) var(--dsw-font-family)",
  "--dsw-font-markdown-table": "var(--dsh-content-font-size-secondary, 13px)/calc(22px + var(--dsh-content-font-delta-secondary, 0px)) var(--dsw-font-family)",
  "--dsw-font-markdown-table-head": "500 var(--dsh-content-font-size-secondary, 13px)/calc(22px + var(--dsh-content-font-delta-secondary, 0px)) var(--dsw-font-family)",
  "--dsw-mask-blur": "none",
  "--dsw-radius-lg": "16px",
  "--dsw-radius-md": "12px",
  "--dsw-radius-panel": "28px",
  "--dsw-radius-sm": "8px",
  "--dsw-radius-xl": "20px",
  "--dsw-radius-xs": "4px",
  "--dsw-specific-bubble": "rgb(44, 44, 46)",
  "--dsw-specific-input-major": "rgb(44, 44, 46)",
  "--dsw-specific-selector": "rgb(53, 54, 56)",
  "--dsw-specific-sidebar-fill": "rgb(27, 27, 28)",
  "--dsw-static-deepseek-400": "rgb(122, 170, 255)",
  "--dsw-static-deepseek-500": "rgb(65, 118, 230)",
}

const pinned = [
  ['修复表格空行', '18:53', 'waiting', '是否按东八区重新解析？'],
  ['接入 MCP', '18:51', 'running', null],
]

const pin = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M5.6 1.9h4.8l-.9 3.4 2.2 2.2v1.2H4.3V7.5l2.2-2.2-.9-3.4Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M8 8.7v5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>`

const pinnedTitles = new Set(pinned.map((r) => r[0]))
const MODE = process.argv[3] === 'recent' ? 'recent' : 'project'

const groups = [
  ['design-system', [
    ['修复底部栏未渲染', '18:40', 'running', null],
    ['定位筛选条件显示为空', '17:22', 'stopped', null],
  ]],
  ['组件库', [
    ['拉取 develop 启动 Storybook', '16:03', 'done', null],
  ]],
  ['api-server', [
    ['修复登录态过期', '15:12', 'done', null],
  ]],
]

const folder = (open) =>
  `<svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="${
    open
      ? 'M2 5.5A1.5 1.5 0 0 1 3.5 4h2.6l1.2 1.4h4.2A1.5 1.5 0 0 1 13 6.9v3.6a1.5 1.5 0 0 1-1.5 1.5h-8A1.5 1.5 0 0 1 2 10.5z'
      : 'M2 5A1.5 1.5 0 0 1 3.5 3.5h2.4l1.3 1.5h4.3A1.5 1.5 0 0 1 13 6.5V11a1.5 1.5 0 0 1-1.5 1.5h-8A1.5 1.5 0 0 1 2 11z'
  }" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>`

const toneOf = (state) =>
  state === 'waiting' ? 'warn'
  : state === 'running' ? 'business'
  : state === 'done' ? 'success'
  : 'idle'

// 和项目内的会话行同一套结构，只是没有缩进。
const sessionRow = ([title, time, state, ask]) => `
        <button class="cxm-row" data-waiting="${state === 'waiting' && ask ? 'true' : 'false'}">
          <span class="cxm-slot">
            <span class="cxm-dot" style="background:var(--dsw-alias-state-${toneOf(state)}-primary)"></span>
          </span>
          <span class="cxm-row-name">${title}</span>
          ${
            state === 'waiting' && ask
              ? `<span class="cxm-row-ask">${ask}</span>`
              : `<span class="cxm-row-time">${time}</span>`
          }
        </button>`

const recentRows = [...pinned.map(r => r)].slice(0,0).concat([['回复两个字：可用','18:47','stopped',null],['确认额度不足接入 AgentPlan','17:58','done',null],['复现并定位甘特图日期错位','16:31','done',null]]).map(sessionRow).join('')

const pinnedBlock = `
        <button class="cxm-group-head" title="置顶">
          <span class="cxm-group-slot">
            <span class="cxm-group-folder">${pin}</span>
            <span class="cxm-group-chevron">
              <svg width="12" height="12" viewBox="0 0 12 12" fill="none" style="transform:rotate(90deg)"><path d="M4.5 2.5 8 6l-3.5 3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
            </span>
          </span>
          <span class="cxm-group-name">置顶</span>
          <span class="cxm-group-count">${pinned.length}</span>
        </button>${pinned.map(sessionRow).join('')}`

const rows = groups
  .map(([project, items]) => {
    const waiting = items.filter((i) => i[2] === 'waiting').length
    const running = items.filter((i) => i[2] === 'running').length
    const badge =
      waiting > 0
        ? `<span class="cxm-chip" data-tone="warn">${waiting} 个等你回答</span>`
        : running > 0
          ? `<span class="cxm-chip" data-tone="business">${running} 个正在跑</span>`
          : ''
    const head = `
        <button class="cxm-group-head" title="${project}">
          <span class="cxm-group-slot">
            <span class="cxm-group-folder">${folder(true)}</span>
            <span class="cxm-group-chevron">
              <svg width="12" height="12" viewBox="0 0 12 12" fill="none" style="transform:rotate(90deg)"><path d="M4.5 2.5 8 6l-3.5 3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
            </span>
          </span>
          <span class="cxm-group-name">${project}</span>
          ${badge}
          <span class="cxm-group-count">${items.length}</span>
        </button>`
    const CAP = 2
    const shown = items.slice(0, CAP)
    const more =
      items.length > CAP
        ? `<button class="cxm-group-more">展开显示 ${items.length - CAP} 个</button>`
        : ''
    const list = shown
      .map(([title, time, state, ask]) => {
        const tone =
          state === 'waiting' ? 'warn'
          : state === 'running' ? 'business'
          : state === 'done' ? 'success'
          : 'idle'
        const isWaiting = state === 'waiting' && ask
        return `
        <button class="cxm-row" data-waiting="${isWaiting ? 'true' : 'false'}">
          <span class="cxm-slot">
            <span class="cxm-dot" style="background:var(--dsw-alias-state-${tone}-primary)"></span>
          </span>
          <span class="cxm-row-name">${title}</span>
          ${
            isWaiting
              ? `<span class="cxm-row-ask">${ask}</span>`
              : `<span class="cxm-row-time">${time}</span>`
          }
        </button>`
      })
      .join('')
    return head + list + more
  })
  .join('')

// Real shapes Codex emits: inline code, bold, links, a list, and a table.
const agent1 = [
  '找到了：暗色下默认态的边框用的是 `border-l2` 这个边框色，在深色背景上几乎看不见；悬停态则错误地复用了默认态。',
  '',
  '改动如下：',
  '',
  '- `--table-border`: `border-l2` → `border-l3`',
  '- 悬停态单独用 **`border-l4`**，不再复用默认态',
  '- 顺带修掉 `hover` 影响相邻元素的问题',
  '',
  '| 场景 | 旧值 | 新值 |',
  '| --- | --- | --- |',
  '| 默认态 | border-l2 | border-l3 |',
  '| 悬停态 | border-l2 | border-l4 |',
  '',
  '改完可以看 [Storybook 对照页](http://127.0.0.1:6211/grid-review/sheet-1.html)。',
].join('\n')

const out = process.argv[2] ?? '/tmp/cxm-preview.png'
// 变体：collapsed 看收起态，mobile 看窄屏覆盖式抽屉，dark 看深色主题。默认是桌面浅色展开态。
const variant = process.argv[3] ?? 'default'
const darkTheme = variant.includes('dark')
const listOpen = variant === 'collapsed' || variant.startsWith('mobile') || variant === 'drawer-closed' ? 'false' : 'true'
const drawer = variant.startsWith('mobile') || variant === 'drawer' || variant === 'drawer-closed' ? 'true' : 'false'
// Chrome headless 的 viewport 最小就是 500px，窗口设更小只会裁掉右边，
// 截出来的图看着像溢出，其实页面本身没问题。
const size = process.argv[4] || (variant.startsWith('mobile') || variant.startsWith('drawer') ? '500,900' : '1200,760')
// 用真实截图当样例，免得预览里是个占位方块。
// 预览用的样例图放在 docs/ 里，别引用本机临时目录（别人跑不起来）。
const SHOT = (() => {
  try {
    return `data:image/png;base64,${readFileSync('docs/sample-shot.png').toString('base64')}`
  } catch {
    return 'data:image/gif;base64,R0lGODlhAQABAAAAACw='
  }
})()

// Codex 发的图走 Markdown 图片语法，后端把本机路径换成 data URL 再交给前端。
const agentShot = `改好了，截图如下：

![附件列的两个图标](${SHOT})

加号已换成小叉图标。`

const htmlPath = `/tmp/cxm-preview-${variant}.html`

const html = `<!doctype html><meta charset="utf-8"><style>
*{box-sizing:border-box}
html,body{margin:0;height:100%;font-family:-apple-system,"PingFang SC",system-ui,sans-serif}
:root{${Object.entries(darkTheme ? dark : light).map(([k, v]) => `${k}:${v}`).join(';')}}
${css}
body{margin:0;background:var(--dsw-alias-bg-base)}
.cxm-page{height:100vh}
${drawer === 'true' ? `/* 抽屉态下宿主把全局面板下移 48px，并在那条带子里放一个浮动侧栏按钮。
   预览照着画出来，标题行才会落在手机上真实的位置上。 */
[data-sidebar-drawer] [data-global-panel]{position:relative;height:100vh;
  padding-top:48px;box-sizing:border-box}
.preview-opener{position:absolute;z-index:20;top:11px;left:12px;width:28px;height:28px;display:flex;
  align-items:center;justify-content:center;border:0;border-radius:var(--dsw-radius-sm);
  background:transparent;color:var(--dsw-alias-label-secondary)}` : ''}
</style>
${drawer === 'true' ? '<div data-sidebar-drawer="true"><div data-global-panel=""><button class="preview-opener" aria-hidden="true" tabindex="-1"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M13.5 1.5H2.5C1.94772 1.5 1.5 1.94772 1.5 2.5V13.5C1.5 14.0523 1.94772 14.5 2.5 14.5H13.5C14.0523 14.5 14.5 14.0523 14.5 13.5V2.5C14.5 1.94772 14.0523 1.5 13.5 1.5Z" stroke="currentColor"/><path d="M5.5 1.5V14.5" stroke="currentColor"/></svg></button>' : ''}
<div class="cxm-page" data-drawer="${drawer}">
  <div class="cxm-list-pane" data-open="${listOpen}">
    <div class="cxm-list-head">
      <h1 class="cxm-list-title"><span>会话</span><span class="cxm-seg" role="tablist" aria-label="分组方式">${MODE === 'project' ? '<button class="cxm-seg-btn" data-active="true" role="tab" aria-selected="true">按项目</button><button class="cxm-seg-btn" data-active="false" role="tab" aria-selected="false">按最近</button>' : '<button class="cxm-seg-btn" data-active="false" role="tab" aria-selected="false">按项目</button><button class="cxm-seg-btn" data-active="true" role="tab" aria-selected="true">按最近</button>'}</span><button class="cxm-icon-btn" data-size="sm" aria-label="刷新" title="刷新"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false"><path d="M14 8a6 6 0 0 1-10.2 4.3L2 10.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/><path d="M2 14v-3.5h3.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/><path d="M2 8a6 6 0 0 1 10.2-4.3L14 5.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/><path d="M14 2v3.5h-3.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg></button></h1>
      <div class="cxm-list-counts">6 个会话 · 2 正在跑 · 1 等你回复</div>
    </div>
    <div class="cxm-list-body">${pinnedBlock}${MODE === 'recent' ? recentRows : rows}</div>
  </div>
  <button class="cxm-drawer-mask" aria-hidden="true"></button>
  <div class="cxm-chat-pane">
    <div class="cxm-chat-head">
      <button class="cxm-list-toggle" aria-label="收起会话列表">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
          <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2" stroke="currentColor" stroke-width="1.3"/>
          <path d="M6.25 2.75v10.5" stroke="currentColor" stroke-width="1.3"/>
          <rect x="3.1" y="4.1" width="2.1" height="7.8" rx="0.9" fill="currentColor"/>
        </svg>
      </button>
      <div class="cxm-chat-titles">
        <h2 class="cxm-chat-name">修表格空行</h2>
        <div class="cxm-chat-meta">design-system · gpt-5-codex · 01a1f73c</div>
      </div>
      <div class="cxm-chat-side">
        <span class="cxm-chip" data-tone="warn">等你回答</span>
        <button class="cxm-icon-btn" aria-label="刷新" title="刷新"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false"><path d="M14 8a6 6 0 0 1-10.2 4.3L2 10.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/><path d="M2 14v-3.5h3.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/><path d="M2 8a6 6 0 0 1 10.2-4.3L14 5.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/><path d="M14 2v3.5h-3.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
      </div>
    </div>
    <div class="cxm-transcript" data-more="true">
      <div class="cxm-more"><button class="cxm-more-btn">加载更早的消息</button></div>
      <div class="cxm-flow">
        <div class="cxm-msg" data-role="user">
          <div class="cxm-shots"><img class="cxm-shot" src="${SHOT}" alt="用户附的图 1"></div>
          <div class="cxm-bubble">附件的这两个图标不符合预期，是什么原因？</div>
          <div class="cxm-stamp">11月30日 18:50</div>
        </div>
        <div class="cxm-work" data-open="false">
          <button class="cxm-work-head" aria-expanded="false">
            <span class="cxm-work-time">用时 6 分钟 29 秒</span>
            <span class="cxm-work-chevron"><svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M4.5 2.5 8 6l-3.5 3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg></span>
          </button>
        </div>
        <div class="cxm-msg" data-role="agent">
          <div class="cxm-bubble">${mdToHtml(agent1)}</div>
          <div class="cxm-files" data-open="false">
            <button class="cxm-files-head" aria-expanded="false">
              <span class="cxm-files-tile" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 20 20" fill="none" focusable="false"><rect x="1.5" y="1.5" width="17" height="17" rx="5" fill="currentColor"/><path d="M7.5 7.3 5.1 10.1l2.4 2.8M12.5 7.3l2.4 2.8-2.4 2.8M11.4 7.1 8.6 13.1" stroke="var(--dsw-alias-label-on-color)" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg></span>
              <span class="cxm-files-titles">
                <span class="cxm-files-title">已编辑 4 个文件</span>
                <span class="cxm-files-stat"><span class="cxm-files-counts"><span class="cxm-files-added">+84</span><span class="cxm-files-deleted">-25</span></span></span>
              </span>
            </button>
            <ul class="cxm-files-list">
              <li><div class="cxm-files-row"><span class="cxm-files-path">packages/table/src/view/table.tsx</span><span class="cxm-files-rowcounts"><span class="cxm-files-added">+65</span><span class="cxm-files-deleted">-35</span></span></div></li>
              <li><div class="cxm-files-row"><span class="cxm-files-path">packages/table/src/view/table.less</span><span class="cxm-files-rowcounts"><span class="cxm-files-added">+43</span><span class="cxm-files-deleted">-7</span></span></div></li>
              <li><div class="cxm-files-row"><span class="cxm-files-path">packages/table/src/__tests__/table.test.tsx</span><span class="cxm-files-rowcounts"><span class="cxm-files-added">+28</span><span class="cxm-files-deleted">-3</span></span></div></li>
              <li><div class="cxm-files-row"><span class="cxm-files-path">packages/table/src/story/table.tsx</span><span class="cxm-files-rowcounts"><span class="cxm-files-added">+11</span><span class="cxm-files-deleted">-0</span></span></div></li>
            </ul>
            <button class="cxm-files-toggle" aria-expanded="false"><span>全部 5 个文件</span><span class="cxm-files-chevron" style="display:inline-flex"><svg width="14" height="14" viewBox="0 0 14 14" fill="none" focusable="false"><path d="M3.5 5.5 7 9l3.5-3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg></span></button>
          </div>
          <div class="cxm-actions" data-clock="end">
            <button class="cxm-action-btn" aria-label="复制" title="复制"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false"><rect x="5.5" y="5.5" width="8" height="8" rx="1.6" stroke="currentColor" stroke-width="1.3"/><path d="M10.5 5.5v-1a1.6 1.6 0 0 0-1.6-1.6H4a1.6 1.6 0 0 0-1.6 1.6v5.4A1.6 1.6 0 0 0 4 11.5h1" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg></button>
            <span class="cxm-actions-end"><span class="cxm-action-clock">11月30日 18:52</span></span>
          </div>
        </div>
        <div class="cxm-msg" data-role="user">
          <div class="cxm-bubble">删掉吧，保留正式记录就行。</div>
          <div class="cxm-stamp">12月1日 18:53</div>
        </div>
        <div class="cxm-msg" data-role="agent">
          <div class="cxm-bubble">${mdToHtml(agentShot)}</div>
        </div>
        <div class="cxm-msg" data-role="agent">
          <div class="cxm-bubble">好，我删掉临时记录。</div>
          <div class="cxm-ask-block">
            <div class="cxm-ask-title">Codex 在等你回答</div>
            <div class="cxm-ask-q">是否删除空白子记录？</div>
          </div>
        </div>
      </div>
    </div>
    <div class="cxm-composer">
      <div class="cxm-opts">
        <span class="cxm-opts-label">Codex 给出的选项（点击填入）：</span>
        <button class="cxm-opt" disabled>删除这条临时记录</button>
        <button class="cxm-opt" disabled>保留测试记录</button>
      </div>
        <div class="cxm-card">
        ${variant === 'attach' ? `<div class="cxm-attach"><div class="cxm-thumb"><img src="${SHOT}" alt="shot.png" title="shot.png"><button class="cxm-thumb-x" aria-label="移除这张图">×</button></div></div>` : ''}
        <div class="cxm-input-wrap">
        <textarea class="cxm-textarea" rows="1" aria-label="给这个 Codex 会话发消息…">${variant === 'attach' ? '这两张图里的图标不对，帮我改成小叉。' : ''}</textarea>
        ${variant === 'attach' ? '' : '<div class="cxm-placeholder" aria-hidden="true">给这个 Codex 会话发消息…</div>'}
        </div>
        <div class="cxm-card-row">
          <button class="cxm-attach-btn" aria-label="添加图片" title="添加图片"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 3v10M3 8h10" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg></button>
          <div class="cxm-trailing">
            <div class="cxm-model-wrap">
            <button class="cxm-model" aria-haspopup="menu" aria-expanded="${variant === 'picker' ? 'true' : 'false'}" title="模型与推理档位"><span class="cxm-model-label">GPT-6.2 Sol / 中</span><svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
            ${variant === 'picker' ? `<div class="cxm-picker" role="menu">
              <div class="cxm-picker-head">模型</div>
              <button class="cxm-picker-item" data-active="true"><span class="cxm-picker-name">GPT-6.2 Sol</span><span class="cxm-picker-desc">默认模型，均衡</span></button>
              <button class="cxm-picker-item"><span class="cxm-picker-name">GPT-6.2 Astra</span><span class="cxm-picker-desc">推理更强，慢一些</span></button>
              <button class="cxm-picker-item"><span class="cxm-picker-name">GPT-6.1 Terra</span><span class="cxm-picker-desc">上一代主力</span></button>
              <div class="cxm-picker-head">推理档位</div>
              <div class="cxm-efforts"><button class="cxm-effort">低</button><button class="cxm-effort" data-active="true">中</button><button class="cxm-effort">高</button><button class="cxm-effort">很高</button></div>
            </div>` : ''}
            </div>
          <button class="cxm-send" ${variant === 'attach' ? '' : 'disabled'} aria-label="发送" title="发送"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M8.3125 0.980183C8.66767 1.0531 8.97902 1.20418 9.2627 1.43233C9.48724 1.61297 9.73029 1.85793 9.97949 2.10714L14.707 6.83468L13.293 8.24874L9 3.95577V15.0417H7V3.95577L2.70703 8.24874L1.29297 6.83468L6.02051 2.10714C6.26971 1.85793 6.51277 1.61297 6.7373 1.43233C6.97662 1.23986 7.28445 1.04402 7.6875 0.980183C7.8973 0.947006 8.1031 0.95516 8.3125 0.980183Z" fill="currentColor"/></svg></button>
          </div>
        </div>
      </div>
      <div class="cxm-statusbar" role="status" data-tone="${variant === 'queued' ? 'ok' : 'plain'}"><span class="cxm-statusbar-dot" aria-hidden="true"></span><span class="cxm-statusbar-text">${variant === 'queued' ? '这条消息排队中，将在下一轮发出。' : 'Enter 发送，Shift+Enter 换行。追加为新的一轮，不打断正在跑的任务。'}</span><div class="cxm-stats" style="margin-left:auto"><span class="cxm-stat-pill" title="10 轮 270 步"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false"><circle cx="8" cy="8.5" r="5.3" stroke="currentColor" stroke-width="1.3"/><path d="M8 5.5v3.2l2 1.3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/><path d="M6.4 1.6h3.2" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg><span class="cxm-stat-label">10 轮 270 步</span></span><span class="cxm-stat-pill" title="33.2M tok"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false"><ellipse cx="8" cy="4" rx="5" ry="2" stroke="currentColor" stroke-width="1.3"/><path d="M3 4v8c0 1.1 2.2 2 5 2s5-.9 5-2V4" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M3 8c0 1.1 2.2 2 5 2s5-.9 5-2" stroke="currentColor" stroke-width="1.3"/></svg><span class="cxm-stat-label">33.2M tok</span><span class="cxm-stat-sep cxm-stat-cache" aria-hidden="true">·</span><span class="cxm-stat-label cxm-stat-cache">缓存命中 99.7%</span></span><span class="cxm-meter" title="上下文占用 20%"><svg viewBox="0 0 14 14" width="14" height="14" aria-hidden="true" focusable="false"><circle class="cxm-meter-track" cx="7" cy="7" r="5.5"/><circle class="cxm-meter-fill" cx="7" cy="7" r="5.5" stroke-dasharray="6.9115 34.5575" transform="rotate(-90 7 7)"/></svg><span>20%</span></span></div></div>
    </div>
  </div>
</div>` + (drawer === 'true' ? '</div></div>' : '')

writeFileSync(htmlPath, html.replaceAll('${listOpen}', listOpen).replaceAll('${drawer}', drawer))
execFileSync(
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ['--headless', '--disable-gpu', `--screenshot=${out}`, `--window-size=${size}`,
   '--hide-scrollbars', '--force-device-scale-factor=2', `file://${htmlPath}`],
  { stdio: 'ignore' },
)
console.log(out)
