export interface XmlNode {
  tag: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
}

export interface ParseXmlOptions {
  skipTags?: ReadonlySet<string>;
}

// Preserves exact document order for mixed text/child nodes without polluting XmlNode shape.
const orderedPartsMap = new WeakMap<XmlNode, Array<string | XmlNode>>();

const ENTITY_RE = /&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g;

function decodeEntities(raw: string): string {
  if (raw.indexOf('&') === -1) return raw;
  return raw.replace(ENTITY_RE, (match, body: string) => {
    switch (body) {
      case 'amp':
        return '&';
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      default: {
        const code =
          body.charCodeAt(1) === 120 /* 'x' */
            ? Number.parseInt(body.slice(2), 16)
            : Number.parseInt(body.slice(1), 10);
        return code >= 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : match;
      }
    }
  });
}

function isWhitespace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13;
}

function isNameStop(code: number): boolean {
  return (
    isWhitespace(code) ||
    code === 47 /* '/' */ ||
    code === 62 /* '>' */ ||
    code === 61 /* '=' */
  );
}

function skipComment(xml: string, pos: number): number {
  const end = xml.indexOf('-->', pos + 4);
  if (end === -1) {
    throw new Error('XML 解析错误：未闭合的注释 <!--');
  }
  return end + 3;
}

function skipPI(xml: string, pos: number): number {
  const end = xml.indexOf('?>', pos + 2);
  if (end === -1) {
    throw new Error('XML 解析错误：未闭合的处理指令 <?');
  }
  return end + 2;
}

function skipCdata(xml: string, pos: number): number {
  const end = xml.indexOf(']]>', pos + 9);
  if (end === -1) {
    throw new Error('XML 解析错误：未闭合的 CDATA 区间');
  }
  return end + 3;
}

function skipDoctype(xml: string, pos: number): number {
  const len = xml.length;
  let i = pos + 2;
  let bracketDepth = 0;

  while (i < len) {
    const ch = xml.charCodeAt(i);
    if (ch === 34 /* '"' */ || ch === 39 /* "'" */) {
      const endQ = xml.indexOf(xml[i], i + 1);
      if (endQ === -1) {
        throw new Error('XML 解析错误：DOCTYPE 内引号未闭合');
      }
      i = endQ + 1;
    } else if (ch === 60 /* '<' */ && xml.startsWith('<!--', i)) {
      i = skipComment(xml, i);
    } else if (ch === 91 /* '[' */) {
      bracketDepth++;
      i++;
    } else if (ch === 93 /* ']' */ && bracketDepth > 0) {
      bracketDepth--;
      i++;
    } else if (ch === 62 /* '>' */ && bracketDepth === 0) {
      return i + 1;
    } else {
      i++;
    }
  }

  throw new Error('XML 解析错误：未闭合的 DOCTYPE 声明');
}

function skipSubtree(xml: string, startPos: number, targetTag: string): number {
  const len = xml.length;
  let pos = startPos;
  let depth = 1;

  while (pos < len) {
    const lt = xml.indexOf('<', pos);
    if (lt === -1) {
      throw new Error(`XML 解析错误：未闭合的标签 <${targetTag}>`);
    }
    pos = lt;

    if (xml.startsWith('<!--', pos)) {
      pos = skipComment(xml, pos);
    } else if (xml.startsWith('<![CDATA[', pos)) {
      pos = skipCdata(xml, pos);
    } else if (xml.startsWith('<?', pos)) {
      pos = skipPI(xml, pos);
    } else if (xml.charCodeAt(pos + 1) === 47 /* '/' */) {
      pos += 2;
      const nameStart = pos;
      while (pos < len && !isNameStop(xml.charCodeAt(pos))) pos++;
      const closeName = xml.slice(nameStart, pos);
      const gt = xml.indexOf('>', pos);
      if (gt === -1) {
        throw new Error(`XML 解析错误：未闭合的结束标签 </${closeName}>`);
      }
      pos = gt + 1;
      if (closeName === targetTag) {
        depth--;
        if (depth === 0) return pos;
      }
    } else {
      pos += 1;
      const nameStart = pos;
      while (pos < len && !isNameStop(xml.charCodeAt(pos))) pos++;
      const openName = xml.slice(nameStart, pos);

      let foundGt = false;
      let selfClosing = false;
      while (pos < len) {
        const ch = xml.charCodeAt(pos);
        if (ch === 34 /* '"' */ || ch === 39 /* "'" */) {
          const endQ = xml.indexOf(xml[pos], pos + 1);
          if (endQ === -1) {
            throw new Error(`XML 解析错误：标签 <${openName}> 内属性值引号未闭合`);
          }
          pos = endQ + 1;
        } else if (ch === 62 /* '>' */) {
          selfClosing = xml.charCodeAt(pos - 1) === 47 /* '/' */;
          pos++;
          foundGt = true;
          break;
        } else {
          pos++;
        }
      }

      if (!foundGt) {
        throw new Error(`XML 解析错误：未闭合的开始标签 <${openName}`);
      }
      if (openName === targetTag && !selfClosing) {
        depth++;
      }
    }
  }

  throw new Error(`XML 解析错误：未闭合的标签 <${targetTag}>`);
}

function appendText(node: XmlNode, chunk: string): void {
  if (!chunk) return;
  const parts = orderedPartsMap.get(node);
  if (parts) {
    parts.push(chunk);
  } else if (node.children.length > 0) {
    orderedPartsMap.set(node, [...node.children, chunk]);
  }
  node.text += chunk;
}

function appendChild(parent: XmlNode, child: XmlNode): void {
  const parts = orderedPartsMap.get(parent);
  if (parts) {
    parts.push(child);
  } else if (parent.text.length > 0) {
    orderedPartsMap.set(parent, [parent.text, ...parent.children, child]);
  }
  parent.children.push(child);
}

export function parseXml(xml: string, options?: ParseXmlOptions): XmlNode {
  const len = xml.length;
  let pos = len > 0 && xml.charCodeAt(0) === 0xfeff ? 1 : 0;
  const skipTags = options?.skipTags;

  const stack: XmlNode[] = [];
  let root: XmlNode | null = null;

  while (pos < len) {
    const lt = xml.indexOf('<', pos);
    if (lt === -1) {
      if (stack.length > 0) {
        appendText(stack[stack.length - 1], decodeEntities(xml.slice(pos)));
      }
      break;
    }

    if (lt > pos && stack.length > 0) {
      appendText(stack[stack.length - 1], decodeEntities(xml.slice(pos, lt)));
    }
    pos = lt;

    if (xml.startsWith('<!--', pos)) {
      pos = skipComment(xml, pos);
      continue;
    }
    if (xml.startsWith('<?', pos)) {
      pos = skipPI(xml, pos);
      continue;
    }
    if (xml.startsWith('<![CDATA[', pos)) {
      const end = xml.indexOf(']]>', pos + 9);
      if (end === -1) {
        throw new Error('XML 解析错误：未闭合的 CDATA 区间');
      }
      if (stack.length > 0) {
        appendText(stack[stack.length - 1], xml.slice(pos + 9, end));
      }
      pos = end + 3;
      continue;
    }
    if (xml.charCodeAt(pos + 1) === 33 /* '!' */) {
      pos = skipDoctype(xml, pos);
      continue;
    }

    // Closing tag </tag>
    if (xml.charCodeAt(pos + 1) === 47 /* '/' */) {
      pos += 2;
      const nameStart = pos;
      while (pos < len && !isNameStop(xml.charCodeAt(pos))) pos++;
      const closeTag = xml.slice(nameStart, pos);
      while (pos < len && isWhitespace(xml.charCodeAt(pos))) pos++;
      if (pos >= len || xml.charCodeAt(pos) !== 62 /* '>' */) {
        throw new Error(`XML 解析错误：未闭合的结束标签 </${closeTag}>`);
      }
      pos++;

      const openNode = stack.pop();
      if (!openNode) {
        throw new Error(`XML 解析错误：意外的结束标签 </${closeTag}>`);
      }
      if (openNode.tag !== closeTag) {
        throw new Error(
          `XML 解析错误：标签不匹配，期望 </${openNode.tag}>，实际为 </${closeTag}>`,
        );
      }
      continue;
    }

    // Opening or self-closing tag
    pos += 1;
    const tagStart = pos;
    while (pos < len && !isNameStop(xml.charCodeAt(pos))) pos++;
    const tag = xml.slice(tagStart, pos);
    if (!tag) {
      throw new Error('XML 解析错误：无效的空标签名');
    }

    const shouldSkip = stack.length > 0 && skipTags !== undefined && skipTags.has(tag);
    const attrs: Record<string, string> = {};
    let selfClosing = false;

    while (pos < len) {
      while (pos < len && isWhitespace(xml.charCodeAt(pos))) pos++;
      if (pos >= len) {
        throw new Error(`XML 解析错误：未闭合的开始标签 <${tag}`);
      }

      const ch = xml.charCodeAt(pos);
      if (ch === 62 /* '>' */) {
        pos++;
        break;
      }
      if (ch === 47 /* '/' */) {
        if (xml.charCodeAt(pos + 1) !== 62 /* '>' */) {
          throw new Error(`XML 解析错误：标签 <${tag}> 中存在非法 '/'`);
        }
        selfClosing = true;
        pos += 2;
        break;
      }

      const attrStart = pos;
      while (pos < len && !isNameStop(xml.charCodeAt(pos))) pos++;
      const attrName = xml.slice(attrStart, pos);
      if (!attrName) {
        throw new Error(`XML 解析错误：标签 <${tag}> 中属性名无效`);
      }

      while (pos < len && isWhitespace(xml.charCodeAt(pos))) pos++;
      if (pos >= len || xml.charCodeAt(pos) !== 61 /* '=' */) {
        throw new Error(`XML 解析错误：属性 "${attrName}" 缺少 '='`);
      }
      pos++;
      while (pos < len && isWhitespace(xml.charCodeAt(pos))) pos++;

      const quote = xml.charCodeAt(pos);
      if (quote !== 34 /* '"' */ && quote !== 39 /* "'" */) {
        throw new Error(`XML 解析错误：属性 "${attrName}" 缺少引号`);
      }
      const valEnd = xml.indexOf(xml[pos], pos + 1);
      if (valEnd === -1) {
        throw new Error(`XML 解析错误：属性 "${attrName}" 引号未闭合`);
      }

      if (!shouldSkip) {
        attrs[attrName] = decodeEntities(xml.slice(pos + 1, valEnd));
      }
      pos = valEnd + 1;
    }

    if (shouldSkip) {
      if (!selfClosing) {
        pos = skipSubtree(xml, pos, tag);
      }
      continue;
    }

    const node: XmlNode = { tag, attrs, children: [], text: '' };
    if (stack.length > 0) {
      appendChild(stack[stack.length - 1], node);
    } else {
      if (root !== null) {
        throw new Error(`XML 解析错误：存在多个根元素 (<${root.tag}> 与 <${tag}>)`);
      }
      root = node;
    }

    if (!selfClosing) {
      stack.push(node);
    }
  }

  if (stack.length > 0) {
    throw new Error(`XML 解析错误：未闭合的标签 <${stack[stack.length - 1].tag}>`);
  }
  if (!root) {
    throw new Error('XML 解析错误：文档为空或未找到根元素');
  }
  return root;
}

export function firstChild(
  node: XmlNode | undefined,
  tag: string,
): XmlNode | undefined {
  if (!node) return undefined;
  return node.children.find((child) => child.tag === tag);
}

export function childrenByTag(
  node: XmlNode | undefined,
  tag: string,
): XmlNode[] {
  if (!node) return [];
  return node.children.filter((child) => child.tag === tag);
}

export function fullText(node: XmlNode | undefined): string {
  if (!node) return '';
  if (node.children.length === 0) return node.text;

  const parts = orderedPartsMap.get(node);
  if (parts) {
    let out = '';
    for (const part of parts) {
      out += typeof part === 'string' ? part : fullText(part);
    }
    return out;
  }

  let out = node.text;
  for (const child of node.children) {
    out += fullText(child);
  }
  return out;
}

export function childText(
  node: XmlNode | undefined,
  tag: string,
): string | undefined {
  const child = firstChild(node, tag);
  if (!child) return undefined;
  return fullText(child).trim();
}

export function childInt(
  node: XmlNode | undefined,
  tag: string,
): number | undefined {
  const raw = childText(node, tag);
  if (raw === undefined || raw === '') return undefined;
  const parsed = Number.parseInt(raw, 10);
  return Number.isNaN(parsed) ? undefined : parsed;
}

export function childFloat(
  node: XmlNode | undefined,
  tag: string,
): number | undefined {
  const raw = childText(node, tag);
  if (raw === undefined || raw === '') return undefined;
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) ? parsed : undefined;
}
