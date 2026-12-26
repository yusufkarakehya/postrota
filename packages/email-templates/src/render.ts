import Mustache from 'mustache';

export interface TemplateContent {
  subject: string;
  html: string;
  text: string | null;
}
export type TemplateData = Record<string, unknown>;

/** The author of a template or the caller has to fix this. The message says what. */
export class TemplateError extends Error {}

type Token = [type: string, value: string, start: number, end: number, children?: Token[]];

function parse(part: string, source: string): Token[] {
  let tokens: Token[];
  try {
    tokens = Mustache.parse(source) as Token[];
  } catch (error) {
    throw new TemplateError(`${part}: ${(error as Error).message}`);
  }
  check(part, tokens);
  return tokens;
}

/** Only escaped values and sections. The rest could inject HTML or read other templates. */
function check(part: string, tokens: Token[]): void {
  for (const [type, value, , , children] of tokens) {
    if (type === '&') {
      throw new TemplateError(`${part}: {{{${value}}}} is not allowed, use {{${value}}}`);
    }
    if (type === '>' || type === '=')
      throw new TemplateError(`${part}: {{${type}}} is not allowed`);
    if (children) check(part, children);
  }
}

/** Variables outside of sections. Without them an email would have a hole in it. */
const requiredNames = (tokens: Token[]): string[] =>
  tokens.filter(([type, value]) => type === 'name' && value !== '.').map(([, value]) => value);

const allNames = (tokens: Token[]): string[] =>
  tokens.flatMap(([type, value, , , children]) => [
    ...(['name', '#', '^'].includes(type) && value !== '.' ? [value] : []),
    ...(children ? allNames(children) : []),
  ]);

function has(data: TemplateData, path: string): boolean {
  let current: unknown = data;
  for (const key of path.split('.')) {
    if (current === null || typeof current !== 'object' || !Object.hasOwn(current, key))
      return false;
    current = (current as TemplateData)[key];
  }
  return current !== null && current !== undefined;
}

const parts = ({ subject, html, text }: TemplateContent): [string, string][] => [
  ['subject', subject],
  ['html', html],
  ['text', text ?? ''],
];

/** Throws a TemplateError when the template cannot be used. Returns the names it mentions. */
export function templateVariables(template: TemplateContent): string[] {
  const names = parts(template).flatMap(([part, source]) => allNames(parse(part, source)));
  return [...new Set(names)].sort();
}

export function renderTemplate(
  template: TemplateContent,
  data: TemplateData,
): { subject: string; html: string; text: string } {
  const missing = parts(template)
    .flatMap(([part, source]) => requiredNames(parse(part, source)))
    .filter((name) => !has(data, name));
  if (missing.length > 0) {
    throw new TemplateError(`Missing variables: ${[...new Set(missing)].join(', ')}`);
  }
  const plain = { escape: (value: unknown) => String(value) };
  const html = Mustache.render(template.html, data);
  const text = template.text
    ? Mustache.render(template.text, data, undefined, plain)
    : htmlToText(html);
  return {
    // A value with a line break must not end the subject header.
    subject: Mustache.render(template.subject, data, undefined, plain)
      .replace(/\p{Cc}+/gu, ' ')
      .trim(),
    html,
    text,
  };
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  nbsp: ' ',
  '#39': "'",
  '#x2F': '/',
  '#x60': '`',
  '#x3D': '=',
};

/** A readable plain-text part for templates that have none. The result is never used as HTML. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(style|script|head|title)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<a\b[^>]*?href="([^"]*)"[^>]*>([\s\S]*?)<\/a\s*>/gi, '$2 ($1)')
    .replace(/\s+/g, ' ')
    .replace(/<(br|\/p|\/div|\/tr|\/h[1-6]|\/li)\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(amp|lt|gt|quot|nbsp|#39|#x2F|#x60|#x3D);/g, (_, name: string) => ENTITIES[name]!)
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
