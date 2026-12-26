import { describe, expect, it } from 'vitest';
import { htmlToText, renderTemplate, STARTERS, TemplateError, templateVariables } from './index.js';

const make = (html: string, subject = 's', text: string | null = null) => ({ subject, html, text });

describe('renderTemplate', () => {
  it('escapes values in HTML but not in text and subject', () => {
    const template = make('<p>{{name}}</p>', '{{name}}', '{{name}}');
    expect(renderTemplate(template, { name: '<b>&"' })).toEqual({
      subject: '<b>&"',
      html: '<p>&lt;b&gt;&amp;&quot;</p>',
      text: '<b>&"',
    });
  });

  it('keeps the subject on one line', () => {
    const { subject } = renderTemplate(make('x', 'Hi {{name}}'), { name: 'a\r\nBcc: b@c.d' });
    expect(subject).toBe('Hi a Bcc: b@c.d');
  });

  it('reports missing variables, also inherited names', () => {
    expect(() => renderTemplate(make('{{a}} {{b.c}} {{constructor}}'), { a: 1, b: {} })).toThrow(
      'Missing variables: b.c, constructor',
    );
  });

  it('renders sections', () => {
    const template = make('{{#items}}<li>{{name}}</li>{{/items}}{{^items}}none{{/items}}');
    expect(renderTemplate(template, { items: [{ name: 'a' }, { name: 'b' }] }).html).toBe(
      '<li>a</li><li>b</li>',
    );
    expect(renderTemplate(template, {}).html).toBe('none');
    expect(templateVariables(template)).toEqual(['items', 'name']);
  });

  it.each(['{{{a}}}', '{{&a}}', '{{>a}}', '{{=<% %>=}}', '{{#a}}{{{b}}}{{/a}}', '{{#a}}', '{{a'])(
    'refuses %s',
    (html) => expect(() => templateVariables(make(html))).toThrow(TemplateError),
  );
});

it('makes readable text from HTML', () => {
  const html =
    '<style>p{}</style><h1>Hi</h1><p>A &amp; B<br>C</p><a href="https:&#x2F;&#x2F;x.y">Go</a>';
  expect(htmlToText(html)).toBe('Hi\nA & B\nC\nGo (https://x.y)');
});

describe('starters', () => {
  it('exist in both languages', () => expect(STARTERS).toHaveLength(20));

  it.each(STARTERS.map((starter) => [`${starter.key}/${starter.locale}`, starter] as const))(
    '%s renders with its sample data',
    (_name, starter) => {
      const { subject, html, text } = renderTemplate(starter, starter.sampleData);
      expect(subject).not.toBe('');
      expect(html + text).not.toContain('{{');
      expect(Object.keys(starter.sampleData).sort()).toEqual(templateVariables(starter));
    },
  );
});
