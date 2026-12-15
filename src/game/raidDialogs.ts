import { readRaid, validate, type Raid } from './raid';

const maxBytes = 5_000_000;

export function raidDialogs() {
  let current: HTMLDialogElement | undefined;

  function panel(title: string, content: string, action: string) {
    const dialog = document.createElement('dialog');
    current = dialog;
    dialog.className = 'raid-dialog';
    dialog.setAttribute('aria-label', title);
    dialog.innerHTML = `<form><h2>◈　${title}</h2>${content}<output role="status"></output>
      <div class="commands"><button type="button">取消</button><button type="submit">${action}</button></div></form>`;
    const form = dialog.querySelector('form')!;
    const submit = form.querySelector<HTMLButtonElement>('[type=submit]')!;
    const output = form.querySelector('output')!;
    const notice = (text: string, error = false) => {
      output.textContent = text;
      output.classList.toggle('error', error);
    };
    const confirm = (perform: () => void) => {
      form.onsubmit = event => {
        event.preventDefault();
        try { perform(); dialog.close(); }
        catch (error) { notice(error instanceof Error ? error.message : String(error), true); }
      };
    };
    dialog.onkeydown = event => event.stopPropagation();
    dialog.onclose = () => dialog.remove();
    form.querySelector<HTMLButtonElement>('.commands button')!.onclick = () => dialog.close();
    document.body.append(dialog);
    dialog.showModal();
    return { dialog, form, submit, notice, confirm };
  }

  function save(initial: string, library: Raid[], write: (name: string) => void) {
    const { form, confirm, notice, submit } = panel('保存副本',
      '<label>副本名称<input autofocus maxlength="32" placeholder="输入 1–32 个字" autocomplete="off"></label>', '保存到副本库');
    const input = form.querySelector('input')!;
    input.value = initial;
    input.select();
    const update = () => {
      const name = input.value.trim();
      const exists = library.some(item => item.name === name);
      submit.disabled = !name;
      submit.textContent = exists ? '确认覆盖' : '保存到副本库';
      notice(!name ? '请输入副本名称。' : exists ? '副本库中已有同名副本。改名可另存一份。' : '保存在本机当前浏览器中，跨设备使用请导出。', exists || !name);
    };
    input.oninput = update;
    update();
    confirm(() => write(input.value.trim()));
  }

  function importRaid(dirty: boolean, apply: (raid: Raid) => void) {
    const { dialog, form, submit, notice, confirm } = panel('导入副本', `
      <label class="drop">选择或拖入 JSON 文件 · 最大 5 MB<input type="file" accept=".json,application/json"></label>
      <label>或粘贴副本 JSON<textarea autofocus spellcheck="false" placeholder="在这里粘贴导出的完整内容"></textarea></label>
      ${dirty ? '<label class="warning"><input type="checkbox" required> 放弃当前未保存的修改</label>' : ''}`, '导入为草稿');
    const picker = form.querySelector<HTMLInputElement>('input[type=file]')!;
    const text = form.querySelector('textarea')!;
    let revision = 0;
    const update = () => {
      revision++;
      submit.disabled = !text.value.trim();
      notice('导入不会覆盖副本库，保存后才会入库。');
    };
    text.oninput = () => { picker.value = ''; update(); };
    update();
    const read = async (file?: File) => {
      if (!file) return;
      text.value = '';
      update();
      const request = revision;
      if (file.size > maxBytes) return notice('文件超过 5 MB。', true);
      notice('正在读取…');
      try {
        const source = await file.text();
        if (request !== revision) return;
        text.value = source;
        update();
        notice(submit.disabled ? '文件为空。' : `已读取 · ${file.name}`, submit.disabled);
      } catch { if (request === revision) notice('文件读取失败，请改用粘贴。', true); }
    };
    picker.onchange = () => read(picker.files?.[0]);
    dialog.ondragover = event => event.preventDefault();
    dialog.ondrop = event => {
      event.preventDefault();
      picker.value = '';
      read(event.dataTransfer?.files[0]);
    };
    confirm(() => {
      if (new Blob([text.value]).size > maxBytes) throw Error('内容超过 5 MB。');
      let data: Raid;
      try { data = readRaid(JSON.parse(text.value.trim())); }
      catch (error) {
        if (error instanceof SyntaxError) throw Error('JSON 格式错误，请检查是否复制了完整内容。');
        if (error instanceof TypeError) throw Error('缺少必要字段，请使用副本编辑器导出的 JSON。');
        throw error;
      }
      apply(data);
    });
  }

  function exportRaid(raid: Raid) {
    const { dialog, form, notice, submit, confirm } = panel('导出副本', `
      <label>副本 JSON<textarea readonly spellcheck="false"></textarea></label>
      <div class="transfer"><a>下载文件</a><button type="button">复制 JSON</button></div>`, '完成');
    form.querySelector<HTMLButtonElement>('.commands button')!.hidden = true;
    confirm(() => {});
    const text = form.querySelector('textarea')!;
    const link = form.querySelector('a')!;
    const copy = form.querySelector<HTMLButtonElement>('.transfer button')!;
    try { validate(raid); }
    catch (error) {
      form.querySelector<HTMLElement>('.transfer')!.hidden = true;
      text.parentElement!.hidden = true;
      submit.textContent = '返回修改';
      notice(`无法导出 · ${error}`, true);
      return;
    }
    text.value = JSON.stringify(raid, null, 2);
    if (new Blob([text.value]).size > maxBytes) text.value = JSON.stringify(raid);
    link.download = `${raid.name.replace(/[\\/:*?"<>|]/g, '_')}.raid.json`;
    link.href = URL.createObjectURL(new Blob([text.value], { type: 'application/json' }));
    dialog.addEventListener('close', () => setTimeout(() => URL.revokeObjectURL(link.href), 1000));
    notice(link.download);
    link.onclick = () => notice('已请求下载。若窗口没有响应，请复制 JSON 并保存为 .raid.json 文件。');
    copy.onclick = async () => {
      text.focus(); text.select();
      try { await navigator.clipboard.writeText(text.value); }
      catch {
        if (!document.execCommand?.('copy')) return notice('已全选，请按 ⌘C 或 Ctrl+C 复制。');
      }
      notice('已复制，可在「导入」中直接粘贴。');
    };
  }

  return {
    save, importRaid, exportRaid,
    discard(apply: () => void) {
      panel('切换副本', '<span>当前草稿有未保存的修改，切换后将丢失。</span>', '放弃修改并切换').confirm(apply);
    },
    get open() { return current?.open; },
    dispose() { current?.close(); current?.remove(); },
  };
}
