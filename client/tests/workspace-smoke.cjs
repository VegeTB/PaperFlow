// Run against an isolated preview containing the two-page workspace fixture.
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');

async function main() {
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge', headless: true });
  try {
    for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
      const mobile = viewport.width < 1024;
      const context = await browser.newContext({ viewport, serviceWorkers: 'block', acceptDownloads: true });
      const base = process.env.PAPERFLOW_URL || 'http://127.0.0.1:18104';
      try {
        if (process.env.PAPERFLOW_PREVIEW_PASSWORD) {
          const auth = await context.request.post(`${base}/api/auth/login`, { data: { password: process.env.PAPERFLOW_PREVIEW_PASSWORD } });
          assert.equal(auth.status(), 200);
        }
        const page = await context.newPage();
        page.setDefaultTimeout(10000);
        const openFixture = async () => {
          const row = page.getByText('PaperFlow browser fixture', { exact: true }).first();
          if (mobile) {
            await row.click();
            await page.getByRole('button', { name: '打开 1:1 双语阅读器' }).last().click();
          } else await row.dblclick();
        };
        let sends = 0;
        const capturedPayloads = [];
        const exceptions = [];
        page.on('pageerror', (error) => exceptions.push(error.message));
        await page.route('**/api/providers', (route) => route.fulfill({ json: [{ id: 'mock', name: 'Mock', is_default: true }] }));
        await page.route('**/api/copilot/chat', (route) => {
          sends++;
          capturedPayloads.push(route.request().postDataJSON());
          return route.fulfill({
            contentType: 'text/event-stream',
            body: 'data: {"type":"delta","delta":"**Mock** summary\\n\\n```py\\nprint(1)\\n```"}\n\ndata: {"type":"done"}\n\n',
          });
        });

        await page.goto(base);

        // Verify Bibliography / Citation Generator modal in Library view
        await page.getByRole('button', { name: '生成参考文献' }).click();
        const citeDialog = page.getByRole('dialog', { name: '参考文献格式化与导出' });
        await citeDialog.waitFor();
        await citeDialog.getByText(/\[1\]/).first().waitFor();
        await citeDialog.getByRole('button', { name: 'IEEE', exact: true }).click();
        await citeDialog.getByRole('button', { name: 'APA 7', exact: true }).click();
        await citeDialog.getByRole('button', { name: 'BibTeX (.bib)' }).click();
        await citeDialog.getByRole('textbox', { name: 'BibTeX 内容' }).waitFor();
        await citeDialog.getByRole('button', { name: '格式化文献表' }).click();
        const bibDocxWait = page.waitForResponse((r) =>
          r.request().method() === 'POST' && r.url().endsWith('/api/citations/export-docx')
        );
        await citeDialog.getByRole('button', { name: '导出 Word (.docx)' }).click();
        const bibDocxResp = await bibDocxWait;
        assert.equal(bibDocxResp.status(), 200);
        assert.ok((bibDocxResp.headers()['content-type'] || '').includes('wordprocessingml.document'));
        await citeDialog.getByRole('button', { name: '关闭参考文献窗口' }).click();

        await page.getByRole('button', { name: '打开 Copilot' }).click();
        assert.equal(sends, 0);
        await page.getByRole('textbox', { name: '向 Copilot 提问' }).fill('Summarize');
        await page.getByRole('button', { name: '发送', exact: true }).click();
        await page.locator('aside[aria-labelledby="copilot-title"] strong').getByText('Mock').waitFor();
        await page.locator('aside[aria-labelledby="copilot-title"] code').getByText('print(1)').waitFor();
        assert.equal(capturedPayloads[0].messages.at(-1).content, 'Summarize');

        // Verify Undo restores draft into composer
        await page.getByRole('button', { name: '撤销上一条指令' }).click();
        assert.equal(await page.getByRole('textbox', { name: '向 Copilot 提问' }).inputValue(), 'Summarize');
        await page.getByRole('button', { name: '发送', exact: true }).click();
        await page.locator('aside[aria-labelledby="copilot-title"] strong').getByText('Mock').waitFor();
        // Ensure final session sync completes before reload
        await page.waitForTimeout(300);

        // Verify server-side persistence across full page reload (auto-resume last session)
        await page.reload();
        await page.getByRole('button', { name: '打开 Copilot' }).click();
        await page.locator('aside[aria-labelledby="copilot-title"] strong').getByText('Mock').waitFor();
        await page.locator('aside[aria-labelledby="copilot-title"] code').getByText('print(1)').waitFor();

        // Verify New Session + History Drawer switch back
        const createSessWait = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/api/copilot/sessions'));
        await page.getByRole('button', { name: '新建会话' }).click();
        await createSessWait;
        await page.getByText('跨设备记忆 · 多会话切换').waitFor();
        await page.getByRole('button', { name: '切换历史会话' }).click();
        const historyList = page.getByRole('region', { name: '历史会话列表' });
        await historyList.getByRole('button', { name: /Summarize/ }).click();
        await page.locator('aside[aria-labelledby="copilot-title"] strong').getByText('Mock').waitFor();
        await page.getByRole('button', { name: '关闭 Copilot' }).click();

        await openFixture();
        await page.getByRole('button', { name: '整理笔记', exact: true }).click();

        const pdf = page.locator('[data-pdf-text="1"]');
        const source = pdf.getByText('This source sentence has a matching translation.', { exact: true });
        await source.waitFor();
        const size = await source.boundingBox();
        assert.ok(size.width > 20 && size.height > 3, JSON.stringify(size));
        await page.locator('#pf-pdf-page-1 canvas').evaluate(async (canvas) => {
          const start = Date.now();
          for (;;) {
            const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
            if (data.some((value, index) => index % 4 === 0 && value < 100 && data[index + 3] === 255)) return;
            if (Date.now() - start > 5000) throw new Error('PDF canvas remained blank');
            await new Promise((resolve) => setTimeout(resolve, 50));
          }
        });

        const selectPdfSource = async (useRange = false) => {
          if (mobile || useRange) {
            await source.evaluate((element) => {
              const selection = window.getSelection();
              const range = document.createRange();
              range.selectNodeContents(element);
              selection.removeAllRanges();
              selection.addRange(range);
            });
          } else {
            const cur = await source.boundingBox();
            await page.mouse.move(cur.x + 1, cur.y + cur.height / 2);
            await page.mouse.down();
            await page.mouse.move(cur.x + cur.width - 1, cur.y + cur.height / 2, { steps: 12 });
            await page.mouse.up();
          }
        };

        // Ensure NO top PDF 标记列表 popup exists anymore
        assert.equal(await page.getByRole('region', { name: 'PDF 标记列表' }).count(), 0);

        // Select PDF text -> floating bubble toolbar appears -> Highlight
        await selectPdfSource();
        const selBubble = page.getByRole('dialog', { name: 'PDF 批注工具栏' });
        await selBubble.waitFor();
        const savedMark = page.waitForResponse((response) => response.request().method() === 'POST' && response.url().endsWith('/pdf-marks'));
        await selBubble.getByRole('button', { name: '高亮选区' }).click();
        const markResponse = await savedMark;
        assert.equal(markResponse.status(), 201);
        const mark = await markResponse.json();
        assert.equal(mark.color, 'amber');
        const markOverlay = page.locator(`#pf-pdf-page-1 [data-pdf-mark-id="${mark.id}"]`).first();
        await markOverlay.waitFor();

        // Click directly on the existing mark on the PDF page -> floating edit bubble opens
        const overlayBox = await markOverlay.boundingBox();
        assert.ok(overlayBox && overlayBox.width > 10, `Unexpected overlay box: ${JSON.stringify(overlayBox)}`);
        await page.mouse.click(overlayBox.x + overlayBox.width / 2, overlayBox.y + overlayBox.height / 2);
        const editBubble = page.getByRole('dialog', { name: '批注详情与编辑' });
        await editBubble.waitFor();

        // Change color to 薄荷绿 (emerald)
        const patchColorWait = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith(`/pdf-marks/${mark.id}`));
        await editBubble.getByRole('button', { name: '薄荷绿' }).click();
        const patchColorRes = await patchColorWait;
        assert.equal(patchColorRes.status(), 200);
        assert.equal((await patchColorRes.json()).color, 'emerald');
        await page.locator(`#pf-pdf-page-1 [data-pdf-mark-id="${mark.id}"][data-pdf-mark-color="emerald"]`).first().waitFor();

        // Switch kind to 批注 and add text note inside bubble
        const patchKindWait = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith(`/pdf-marks/${mark.id}`));
        await editBubble.getByRole('button', { name: '切换为批注' }).click();
        assert.equal((await patchKindWait).status(), 200);
        await editBubble.getByRole('textbox', { name: 'PDF 批注内容' }).fill('Study mark');
        const patchNoteWait = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith(`/pdf-marks/${mark.id}`));
        await editBubble.getByRole('button', { name: '保存批注', exact: true }).click();
        assert.equal((await patchNoteWait).status(), 200);
        await editBubble.getByText('Study mark', { exact: true }).waitFor();
        await editBubble.getByRole('button', { name: '关闭批注气泡' }).click();

        // Verify mark scales proportionally on zoom
        const beforeZoom = await markOverlay.boundingBox();
        await page.getByRole('button', { name: '放大 PDF' }).click();
        await page.waitForFunction(
          ({ id, width }) => document.querySelector(`#pf-pdf-page-1 [data-pdf-mark-id="${id}"]`).getBoundingClientRect().width > width,
          { id: mark.id, width: beforeZoom.width }
        );

        // Verify PDF selection -> Ask Copilot quote injection inside floating bubble (must NOT auto-send)
        await selectPdfSource(true);
        await selBubble.waitFor();
        const sendsBeforeQuote = sends;
        await selBubble.getByRole('button', { name: '用 Copilot 提问选区' }).click();
        assert.equal(sends, sendsBeforeQuote, 'Injecting quote must not auto-send');
        const copilotPane = page.getByRole('complementary', { name: 'Copilot' });
        await copilotPane.waitFor();
        await copilotPane.getByText(/已引用：第 1 页/).waitFor();
        await copilotPane.getByText(/This source sentence has a matching translation/).last().waitFor();

        if (!mobile) {
          // Non-blocking vertical three-column check: clicking outside keeps docked Copilot open
          await page.getByRole('button', { name: '缩小 PDF' }).click();
          assert.equal(await copilotPane.isVisible(), true, 'Docked Copilot must remain open when interacting outside');

          // Switch context mode to 整篇 and verify outgoing payload sends contextMode: full_paper
          await copilotPane.getByRole('button', { name: /整篇/ }).click();
          await copilotPane.getByRole('textbox', { name: '向 Copilot 提问' }).fill('Explain full paper quote');
          await copilotPane.getByRole('button', { name: '发送', exact: true }).click();
          await page.waitForFunction(() => document.querySelectorAll('aside[aria-labelledby="copilot-title"] .copilot-md').length >= 2);
          const lastPayload = capturedPayloads.at(-1);
          assert.equal(lastPayload.contextMode, 'full_paper', `Expected full_paper, got ${lastPayload.contextMode}`);
          assert.ok(lastPayload.quote && lastPayload.quote.text.includes('This source sentence'), 'Expected attached quote in payload');
          assert.ok(lastPayload.messages.length >= 3, 'Expected unified session history preserved across Library -> Paper');

          // Verify one-click Insert Reply to Note (Markdown -> Tiptap nodes)
          await copilotPane.getByRole('button', { name: '插入到当前整理笔记' }).last().click();
          const noteBox = page.getByRole('textbox', { name: '笔记正文' });
          await noteBox.locator('strong').getByText('Mock').last().waitFor();
          await noteBox.locator('code').getByText('print(1)').last().waitFor();
        }
        await page.getByRole('button', { name: '关闭 Copilot' }).click();

        // Verify PDF pane in 整理笔记 mode scrolls freely to Page 2 without snapping back to Page 1
        if (!mobile) {
          const scrollBefore = await page.locator('[data-pdf-scroll]').evaluate((el) => {
            const p2 = document.getElementById('pf-pdf-page-2');
            if (p2) {
              el.scrollTop = p2.offsetTop;
            }
            return el.scrollTop;
          });
          await page.waitForTimeout(700);
          const scrollAfter = await page.locator('[data-pdf-scroll]').evaluate((el) => el.scrollTop);
          assert.ok(scrollBefore > 100 && scrollAfter >= scrollBefore - 80, `PDF snapped back to top! before=${scrollBefore} after=${scrollAfter}`);
          await page.locator('[data-pdf-scroll]').evaluate((el) => { el.scrollTop = 0; });
          // Ensure debounced last_page save returns to Page 1 for the next viewport test
          await page.waitForTimeout(800);
        }

        if (mobile) await page.getByRole('button', { name: /本页 1:1 译文/ }).click();
        await page.locator('[data-pdf-translation="fixture-paragraph"]').evaluate((element) => {
          const range = document.createRange();
          range.selectNodeContents(element);
          const selection = window.getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
        });
        if (mobile) await page.getByRole('button', { name: '定位原文' }).click();
        await page.locator('#pf-pdf-page-1 [data-pdf-source-highlight="1"]').first().waitFor();
        if (mobile) await page.getByRole('button', { name: /本页 1:1 译文/ }).click();
        await page.getByRole('button', { name: '引用译文' }).click();
        const editor = page.getByRole('textbox', { name: '笔记正文' });
        await editor.getByText(/This is the fixture translation/).last().waitFor();
        await page.getByRole('button', { name: '插入表格' }).click();
        await editor.locator('table').first().waitFor();
        await editor.press('End');
        await editor.press('Enter');
        await page.keyboard.insertText(`Browser note ${viewport.width}`);
        await page.getByRole('button', { name: '保存笔记' }).click();
        await page.getByRole('status').getByText('已同步', { exact: true }).waitFor();

        // Verify .docx export endpoint returns HTTP 200 with OOXML Word MIME type
        const docxWait = page.waitForResponse((response) =>
          response.request().method() === 'POST' && response.url().endsWith('/study-note/export-docx')
        );
        await page.getByRole('button', { name: '导出 Word (.docx)' }).click();
        const docxResp = await docxWait;
        assert.equal(docxResp.status(), 200);
        assert.ok(
          (docxResp.headers()['content-type'] || '').includes('wordprocessingml.document'),
          `Unexpected content-type: ${docxResp.headers()['content-type']}`
        );

        await page.getByRole('button', { name: '打开 Copilot' }).click();
        await page.getByRole('button', { name: '关闭 Copilot' }).click();
        await page.reload();
        await openFixture();
        await page.getByRole('button', { name: '整理笔记', exact: true }).click();
        if (mobile) await page.getByRole('button', { name: '笔记', exact: true }).click();
        await editor.getByText(`Browser note ${viewport.width}`, { exact: false }).last().waitFor();

        // Verify PDF mark persisted across reload, is searchable in left index 批注 tab, and opens bubble on click
        await page.getByRole('button', { name: '目录与批注索引' }).click();
        const sidebarAside = page.locator('aside').filter({ has: page.getByRole('button', { name: '缩略图' }) }).first();
        await sidebarAside.getByRole('button', { name: /批注/ }).click();
        await sidebarAside.getByPlaceholder('搜索本文批注...').fill('Study mark');
        await sidebarAside.getByRole('button', { name: /Study mark/ }).first().click();
        const reopenedBubble = page.getByRole('dialog', { name: '批注详情与编辑' });
        await reopenedBubble.waitFor();
        await reopenedBubble.getByText('Study mark', { exact: true }).waitFor();

        // Delete mark through the floating bubble itself
        const deleteWait = page.waitForResponse((r) => r.request().method() === 'DELETE' && r.url().endsWith(`/pdf-marks/${mark.id}`));
        await reopenedBubble.getByRole('button', { name: '删除标记' }).click();
        assert.equal((await deleteWait).status(), 200);
        // Clean up Copilot sessions created during this viewport run so next viewport starts clean
        const sessListRes = await context.request.get(`${base}/api/copilot/sessions`);
        assert.equal(sessListRes.status(), 200);
        const sessListJson = await sessListRes.json();
        for (const s of sessListJson.sessions || []) {
          assert.equal((await context.request.delete(`${base}/api/copilot/sessions/${s.id}`)).status(), 200);
        }
        assert.deepEqual(exceptions, []);
        console.log(`${viewport.width}x${viewport.height}: Floating PDF bubble (create/click/color/kind/note/delete/index), Copilot, note save/reload & DOCX export OK`);
      } finally { await context.close(); }
    }
  } finally { await browser.close(); }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
