import { formKey, formRows, type Form, type FormAction } from "./form.ts";
import { pickerKey, pickerRows, type Picker } from "./picker.ts";

export interface Drawn {
  rows: string[];
  /** Where the caret is: row and column, from 0. */
  cursor?: [number, number];
}

/** What takes the place of the input line for a while (a picker, a form); the newest one gets the keys. */
export interface Overlay {
  /**
   * Each frame draws it for the terminal and, with the /tracker page open, again at the page's width (`page`): one
   * drawing leaves nothing behind that changes the other, so a place to scroll to is kept for each. The page's box
   * scrolls, so there what does not fit in a row goes on below, and may take more than `maxRows`.
   */
  rows(cols: number, maxRows: number, page?: boolean): Drawn;
  key(key: string): void;
}

export const pickerOverlay = (picker: Picker, on: (result: NonNullable<ReturnType<typeof pickerKey>>) => void): Overlay => ({
  rows: (cols, maxRows, page) => ({ rows: pickerRows(picker, cols, maxRows, true, page) }),
  key: (key) => {
    const result = pickerKey(picker, key);
    if (result) on(result);
  },
});

export const formOverlay = (form: Form, on: (action: NonNullable<FormAction>) => void): Overlay => ({
  rows: (cols, _, page) => formRows(form, cols, true, Infinity, page),
  key: (key) => {
    const action = formKey(form, key);
    if (action) on(action);
  },
});
