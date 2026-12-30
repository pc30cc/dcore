import { cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SaveBar } from '../src/components/layout/SaveBar';
import { I18nProvider } from '../src/i18n/I18nProvider';
import { messages } from '../src/i18n/messages';
import { resetPanel } from './panel';

/** The foot of the editor pages, as a thumb meets it on a phone. */

beforeEach(resetPanel);

const show = (props: { dirty: boolean; notice?: string }, press = vi.fn()) => {
  cleanup();
  window.localStorage.setItem('admin.locale', 'fa');
  render(
    <I18nProvider>
      <input aria-label="A field" defaultValue="typed" />
      <SaveBar notice={props.notice === undefined ? null : () => props.notice!} dirty={props.dirty}>
        <button type="button" onClick={press}>
          Save
        </button>
      </SaveBar>
    </I18nProvider>,
  );
  return press;
};

describe('the save bar', () => {
  it('leaves a field its focus while a button is pressed, and takes it once the press is over', () => {
    const press = show({ dirty: true });
    const field = screen.getByLabelText('A field');
    field.focus();
    const button = screen.getByRole('button', { name: 'Save' });
    const down = createEvent.mouseDown(button);
    fireEvent(button, down);
    // Not taken: the field stays focused, so the bar stays where the finger is.
    expect(down.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(field);
    fireEvent.click(button);
    expect(press).toHaveBeenCalledTimes(1);
    expect(document.activeElement).not.toBe(field);
  });

  it('says whether something waits, or what keeps it from being saved in its place, and is not in a phone’s way while there is nothing to do', () => {
    const bar = () => document.querySelector('[data-slot="save-bar"]')!.className.split(' ');
    show({ dirty: true });
    screen.getByText(messages.fa['form.unsaved']);
    expect(bar()).not.toContain('max-lg:hidden');
    show({ dirty: false });
    screen.getByText(messages.fa['form.noChanges']);
    expect(bar()).toContain('max-lg:hidden');
    show({ dirty: false, notice: 'The server did not answer' });
    screen.getByText('The server did not answer');
    expect(screen.queryByText(messages.fa['form.noChanges'])).toBeNull();
    expect(bar()).not.toContain('max-lg:hidden');
  });
});
