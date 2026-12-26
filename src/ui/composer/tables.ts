/**
 * Tables in the composer: for cells pasted from a spreadsheet or a web
 * page. There's no button to make one; Tab goes to the next cell.
 */
import {
  Table,
  TableCell,
  TableHeader,
  TableRow,
} from "@tiptap/extension-table";
import { mergeAttributes, type AnyExtension } from "@tiptap/core";

/** Written into the mail: recipients don't have the app's styles. */
const CELL = { style: "border:1px solid #c0c0c0;padding:2px 8px" };

export const tableExtensions: readonly AnyExtension[] = [
  Table.extend({
    // Without the column widths of Tiptap's own (for resizing).
    renderHTML({ HTMLAttributes }) {
      return [
        "table",
        mergeAttributes(HTMLAttributes, { style: "border-collapse:collapse" }),
        ["tbody", 0],
      ];
    },
  }),
  TableRow,
  TableCell.configure({ HTMLAttributes: CELL }),
  TableHeader.configure({ HTMLAttributes: CELL }),
];
