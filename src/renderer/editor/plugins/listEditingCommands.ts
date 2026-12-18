import { NodeRange, type Node as PMNode, type NodeType } from 'prosemirror-model'
import { TextSelection, type Command, type EditorState, type Transaction } from 'prosemirror-state'
import { liftListItem, splitListItem } from 'prosemirror-schema-list'
import { canJoin } from 'prosemirror-transform'
import { markoraSchema } from '../schema'

export function isListNodeType(type: NodeType): boolean {
  return (
    type === markoraSchema.nodes.bullet_list ||
    type === markoraSchema.nodes.ordered_list ||
    type === markoraSchema.nodes.task_list
  )
}

export function isListItemNodeType(type: NodeType): boolean {
  return type === markoraSchema.nodes.list_item || type === markoraSchema.nodes.task_item
}

function isEmptyListItemNode(item: PMNode): boolean {
  return (
    isListItemNodeType(item.type) &&
    item.childCount === 1 &&
    item.firstChild?.type === markoraSchema.nodes.paragraph &&
    item.firstChild.content.size === 0
  )
}

/**
 * Descends down the trailing edge of a list (or nested lists) to locate the last
 * editable textblock (paragraph/heading) so a following paragraph can merge inline onto it.
 */
function findDeepestTrailingTextblock(
  node: PMNode,
  nodePos: number
): { node: PMNode; pos: number; endPos: number } | null {
  let cur = node
  let curPos = nodePos
  while (!cur.isTextblock) {
    if (cur.childCount === 0 || cur.isAtom) return null
    let childOffset = 1
    for (let i = 0; i < cur.childCount - 1; i++) {
      childOffset += cur.child(i).nodeSize
    }
    const lastChild = cur.lastChild!
    curPos += childOffset
    cur = lastChild
  }
  if (cur.type !== markoraSchema.nodes.paragraph && cur.type !== markoraSchema.nodes.heading) {
    return null
  }
  return {
    node: cur,
    pos: curPos,
    endPos: curPos + 1 + cur.content.size
  }
}

/**
 * Lifts a list_item / task_item out one level, even when nested inside a different
 * list-item flavor (e.g., task_item inside list_item or vice versa).
 */
function liftItemOneLevel(state: EditorState, dispatch?: (tr: Transaction) => void): boolean {
  const { $from } = state.selection
  if ($from.depth < 3) return false
  const itemDepth = $from.depth - 1
  const itemNode = $from.node(itemDepth)
  if (!isListItemNodeType(itemNode.type)) return false

  if (liftListItem(itemNode.type)(state, dispatch)) {
    return true
  }

  // Fallback for mixed nesting (e.g. task_item inside bullet_list/list_item or list_item inside task_item)
  const listDepth = itemDepth - 1
  if (listDepth < 2) return false
  const outerItemDepth = listDepth - 1
  const outerItem = $from.node(outerItemDepth)
  if (!isListItemNodeType(outerItem.type)) return false

  const targetItemType = outerItem.type
  if (!dispatch) return true

  // Convert current item temporarily to match outer item's type? Simpler: lift directly out of inner list into outerItem,
  // then split outerItem into a new sibling outerItem.
  const listNode = $from.node(listDepth)
  const itemIdx = $from.index(listDepth)
  const itemFrom = $from.before(itemDepth)
  const itemTo = $from.after(itemDepth)
  const converted = targetItemType.create(
    targetItemType === markoraSchema.nodes.task_item ? { checked: false } : null,
    itemNode.content
  )

  const outerItemAfter = $from.after(outerItemDepth)
  const tr = state.tr
  const cursorRel = $from.pos - itemFrom

  // Remove item from inner list (or remove inner list entirely if it only had this item)
  if (listNode.childCount === 1) {
    tr.delete($from.before(listDepth), $from.after(listDepth))
  } else {
    tr.delete(itemFrom, itemTo)
  }

  const insertPos = tr.mapping.map(outerItemAfter)
  tr.insert(insertPos, converted)
  const nextCursor = Math.min(insertPos + cursorRel, tr.doc.content.size - 1)
  tr.setSelection(TextSelection.create(tr.doc, nextCursor))
  dispatch(tr.scrollIntoView())
  return true
}

/**
 * Custom list Enter handler:
 * - When cursor is at offset 0 of a NON-EMPTY list item whose immediately preceding sibling
 *   list item is ALREADY empty, pressing Enter does NOT spawn another empty bullet/number above;
 *   instead it preserves the empty item above and lifts/outdents the current non-empty item
 *   up one level (to parent list's bullet/number, or to a normal paragraph if at top level).
 * - Otherwise delegates cleanly to ProseMirror's `splitListItem`.
 */
export function handleListEnterCommand(state: EditorState, dispatch?: (tr: Transaction) => void): boolean {
  const { selection } = state
  if (!selection.empty) return false
  const { $from } = selection
  if ($from.parent.type !== markoraSchema.nodes.paragraph) return false

  if ($from.depth >= 3) {
    const itemDepth = $from.depth - 1
    const listDepth = itemDepth - 1
    const itemNode = $from.node(itemDepth)
    const listNode = $from.node(listDepth)

    if (
      isListItemNodeType(itemNode.type) &&
      isListNodeType(listNode.type) &&
      $from.index(itemDepth) === 0 &&
      $from.parentOffset === 0 &&
      $from.parent.content.size > 0
    ) {
      const itemIdx = $from.index(listDepth)
      if (itemIdx > 0 && isEmptyListItemNode(listNode.child(itemIdx - 1))) {
        return liftItemOneLevel(state, dispatch)
      }
    }
  }

  return (
    splitListItem(markoraSchema.nodes.task_item)(state, dispatch) ||
    splitListItem(markoraSchema.nodes.list_item)(state, dispatch)
  )
}

/**
 * Lifts an indented continuation paragraph (child index >= 1 inside a list_item / task_item)
 * cleanly out of its enclosing list to become a normal paragraph (or one level up if nested).
 */
function liftContinuationParagraphOutOfList(
  state: EditorState,
  dispatch?: (tr: Transaction) => void
): boolean {
  const { $from } = state.selection
  if ($from.depth < 3) return false
  const paraDepth = $from.depth
  const itemDepth = paraDepth - 1
  const listDepth = itemDepth - 1
  const itemNode = $from.node(itemDepth)
  const listNode = $from.node(listDepth)
  if (!isListItemNodeType(itemNode.type) || !isListNodeType(listNode.type)) return false
  const paraIdx = $from.index(itemDepth)
  if (paraIdx < 1) return false

  const paraNode = $from.parent
  const paraFrom = $from.before(paraDepth)
  const paraTo = $from.after(paraDepth)
  const targetDepth = listDepth - 1

  // Fast path: standard ProseMirror NodeRange lift out of list_item + enclosing list
  const range = new NodeRange(state.doc.resolve(paraFrom), state.doc.resolve(paraTo), itemDepth)
  try {
    const testTr = state.tr.lift(range, targetDepth)
    if (dispatch) {
      const mapped = testTr.mapping.map($from.pos)
      testTr.setSelection(TextSelection.create(testTr.doc, mapped))
      dispatch(testTr.scrollIntoView())
    }
    return true
  } catch {
    // Fallback when trailing children inside `itemNode` start with a non-paragraph (e.g. a nested sublist)
  }

  if (!dispatch) return true

  const itemIdx = $from.index(listDepth)
  const listFrom = $from.before(listDepth)
  const listTo = $from.after(listDepth)

  const beforeItemChildren: PMNode[] = []
  const afterItemChildren: PMNode[] = []
  for (let i = 0; i < itemNode.childCount; i++) {
    if (i < paraIdx) beforeItemChildren.push(itemNode.child(i))
    else if (i > paraIdx) afterItemChildren.push(itemNode.child(i))
  }

  const prevItems: PMNode[] = []
  for (let i = 0; i < itemIdx; i++) prevItems.push(listNode.child(i))
  if (beforeItemChildren.length > 0) {
    prevItems.push(itemNode.type.create(itemNode.attrs, beforeItemChildren))
  }

  const afterItems: PMNode[] = []
  for (let i = itemIdx + 1; i < listNode.childCount; i++) afterItems.push(listNode.child(i))

  const replacement: PMNode[] = []
  if (prevItems.length > 0) {
    replacement.push(listNode.type.create(listNode.attrs, prevItems))
  }

  // Offset of lifted paragraph relative to listFrom
  const liftedParaOffset = replacement.reduce((sum, n) => sum + n.nodeSize, 0)
  replacement.push(paraNode)

  // Preserve any trailing sub-blocks that sat after the continuation paragraph inside the same list_item
  for (const tailChild of afterItemChildren) {
    replacement.push(tailChild)
  }

  if (afterItems.length > 0) {
    const nextAttrs =
      listNode.type === markoraSchema.nodes.ordered_list
        ? { ...listNode.attrs, order: Number(listNode.attrs.order || 1) + prevItems.length }
        : listNode.attrs
    replacement.push(listNode.type.create(nextAttrs, afterItems))
  }

  const tr = state.tr.replaceWith(listFrom, listTo, replacement)
  tr.setSelection(TextSelection.create(tr.doc, listFrom + liftedParaOffset + 1 + $from.parentOffset))
  dispatch(tr.scrollIntoView())
  return true
}

/**
 * Custom list Backspace handler implementing:
 * 1. Non-list paragraph directly after a list -> merges inline directly onto the end of the
 *    last list item's text (NEVER wrapping into a new list item).
 * 2. List item first paragraph at offset 0:
 *    - If preceded by a sibling list item -> removes the bullet/number and turns it into an
 *      indented continuation paragraph inside the previous list item ("单纯缩进样子").
 *    - If first item of a nested list -> converts into an indented continuation paragraph under
 *      the parent list item (removing the inner bullet/number).
 *    - If first item of a top-level list -> lifts directly to a normal flush-left paragraph.
 * 3. Indented continuation paragraph (child index >= 1 inside a list item) at offset 0:
 *    - Lifts out of the list into a normal flush-left paragraph (or one level up if nested),
 *      instead of jumping straight back into the previous item's line!
 */
export function handleListBackspaceCommand(state: EditorState, dispatch?: (tr: Transaction) => void): boolean {
  const { selection } = state
  if (!selection.empty) return false
  const { $from } = selection
  if ($from.parentOffset !== 0) return false
  if ($from.parent.type !== markoraSchema.nodes.paragraph && $from.parent.type !== markoraSchema.nodes.heading) {
    return false
  }

  const blockDepth = $from.depth
  const parentDepth = blockDepth - 1
  const parentNode = $from.node(parentDepth)
  const blockIdx = $from.index(parentDepth)

  // Case A: Non-list paragraph/heading directly preceded by a list at the same level
  // (must NOT be an indented continuation paragraph inside a list_item, which lifts out first in Case B)
  // -> merge inline content directly onto the end of the preceding list's last item!
  if (!isListItemNodeType(parentNode.type) && blockIdx > 0 && isListNodeType(parentNode.child(blockIdx - 1).type)) {
    const prevList = parentNode.child(blockIdx - 1)
    const curBlockFrom = $from.before(blockDepth)
    const curBlockTo = $from.after(blockDepth)
    const prevListPos = curBlockFrom - prevList.nodeSize
    const trailing = findDeepestTrailingTextblock(prevList, prevListPos)
    if (trailing) {
      if (!dispatch) return true
      const tr = state.tr
      const inlineContent = $from.parent.content
      tr.delete(curBlockFrom, curBlockTo)
      if (inlineContent.size > 0) {
        tr.insert(trailing.endPos, inlineContent)
      }
      tr.setSelection(TextSelection.create(tr.doc, trailing.endPos))
      dispatch(tr.scrollIntoView())
      return true
    }
  }

  // Case B & C: Inside a list_item / task_item
  if (blockDepth >= 3 && isListItemNodeType(parentNode.type) && $from.parent.type === markoraSchema.nodes.paragraph) {
    const itemDepth = parentDepth
    const listDepth = itemDepth - 1
    const listNode = $from.node(listDepth)
    if (!isListNodeType(listNode.type)) return false

    // Case B (Step 2): Cursor at offset 0 of an indented continuation paragraph (child index >= 1)
    // -> lift out to normal paragraph (one level up) instead of immediately merging onto prev line!
    if (blockIdx >= 1) {
      return liftContinuationParagraphOutOfList(state, dispatch)
    }

    // Case C (Step 1): Cursor at offset 0 of the first paragraph of a list_item / task_item
    // H6 (Typora habit): For a task_item (`- [ ]`), Backspace #1 removes the checkbox first
    // and converts it into a plain bullet list item (`•`), keeping cursor at offset 0!
    if (parentNode.type === markoraSchema.nodes.task_item && listNode.type === markoraSchema.nodes.task_list) {
      if (!dispatch) return true
      const itemIdx = $from.index(listDepth)
      const listFrom = $from.before(listDepth)
      const listTo = $from.after(listDepth)

      const beforeTasks: PMNode[] = []
      const afterTasks: PMNode[] = []
      for (let i = 0; i < listNode.childCount; i++) {
        if (i < itemIdx) beforeTasks.push(listNode.child(i))
        else if (i > itemIdx) afterTasks.push(listNode.child(i))
      }

      const replacement: PMNode[] = []
      if (beforeTasks.length > 0) {
        replacement.push(markoraSchema.nodes.task_list.create(listNode.attrs, beforeTasks))
      }
      const bulletOffset = replacement.reduce((sum, n) => sum + n.nodeSize, 0)
      const bulletItem = markoraSchema.nodes.list_item.create(null, parentNode.content)
      replacement.push(markoraSchema.nodes.bullet_list.create(null, [bulletItem]))
      if (afterTasks.length > 0) {
        replacement.push(markoraSchema.nodes.task_list.create(listNode.attrs, afterTasks))
      }

      const tr = state.tr.replaceWith(listFrom, listTo, replacement)
      // Inside bullet_list(1) -> list_item(1) -> paragraph(1) = +3
      tr.setSelection(TextSelection.create(tr.doc, listFrom + bulletOffset + 3))
      dispatch(tr.scrollIntoView())
      return true
    }

    const itemIdx = $from.index(listDepth)
    if (itemIdx > 0) {
      // Preceded by a sibling list item -> remove bullet/number, turn into indented continuation paragraph!
      const joinPos = $from.before(itemDepth)
      if (canJoin(state.doc, joinPos)) {
        if (!dispatch) return true
        const tr = state.tr.join(joinPos)
        const mapped = tr.mapping.map($from.pos)
        tr.setSelection(TextSelection.create(tr.doc, mapped))
        dispatch(tr.scrollIntoView())
        return true
      }
    }

    // First item of a nested list inside an outer list_item -> remove inner bullet/number,
    // turning it into an indented continuation paragraph inside the outer list_item!
    if (listDepth >= 2 && isListItemNodeType($from.node(listDepth - 1).type)) {
      const itemNode = parentNode
      const listFrom = $from.before(listDepth)
      const listTo = $from.after(listDepth)
      if (!dispatch) return true
      const liftedBlocks: PMNode[] = []
      itemNode.forEach((c) => liftedBlocks.push(c))
      let tr: Transaction
      if (listNode.childCount === 1) {
        tr = state.tr.replaceWith(listFrom, listTo, liftedBlocks)
        tr.setSelection(TextSelection.create(tr.doc, listFrom + 1))
      } else {
        const restItems: PMNode[] = []
        for (let i = 1; i < listNode.childCount; i++) restItems.push(listNode.child(i))
        const restList = listNode.type.create(listNode.attrs, restItems)
        tr = state.tr.replaceWith(listFrom, listTo, [...liftedBlocks, restList])
        tr.setSelection(TextSelection.create(tr.doc, listFrom + 1))
      }
      dispatch(tr.scrollIntoView())
      return true
    }

    // First item of a top-level list -> lift directly to a normal flush-left paragraph!
    return liftItemOneLevel(state, dispatch)
  }

  return false
}

/**
 * Custom list Delete (forward delete) handler:
 * When cursor is at the VERY END of the trailing item of a list and the immediately following
 * sibling block is a non-list paragraph (or heading), pressing Delete merges that following
 * paragraph's inline content directly onto the end of the list item (NEVER wrapping it into a new item).
 */
export function handleListDeleteCommand(state: EditorState, dispatch?: (tr: Transaction) => void): boolean {
  const { selection } = state
  if (!selection.empty) return false
  const { $from } = selection
  if ($from.parent.type !== markoraSchema.nodes.paragraph && $from.parent.type !== markoraSchema.nodes.heading) {
    return false
  }
  if ($from.parentOffset !== $from.parent.content.size) return false

  // Walk upward while staying on the very last child of each enclosing block/list_item/list
  let outermostListDepth = -1
  for (let d = $from.depth; d >= 1; d--) {
    const parent = $from.node(d - 1)
    const idx = $from.index(d - 1)
    const node = $from.node(d)
    if (isListNodeType(node.type)) {
      outermostListDepth = d
      if (idx + 1 < parent.childCount) {
        break
      }
    }
    if (idx !== parent.childCount - 1) {
      break
    }
  }

  if (outermostListDepth < 1) return false

  const container = $from.node(outermostListDepth - 1)
  const listIdx = $from.index(outermostListDepth - 1)
  if (listIdx + 1 >= container.childCount) return false

  const nextBlock = container.child(listIdx + 1)
  if (nextBlock.type !== markoraSchema.nodes.paragraph && nextBlock.type !== markoraSchema.nodes.heading) {
    return false
  }

  if (!dispatch) return true
  const nextFrom = $from.after(outermostListDepth)
  const nextTo = nextFrom + nextBlock.nodeSize
  const curEndPos = $from.pos

  const tr = state.tr
  tr.delete(nextFrom, nextTo)
  if (nextBlock.content.size > 0) {
    tr.insert(curEndPos, nextBlock.content)
  }
  tr.setSelection(TextSelection.create(tr.doc, curEndPos))
  dispatch(tr.scrollIntoView())
  return true
}

/**
 * H3 (Typora habit): When cursor is at the very start (offset 0) of a list item that could NOT
 * be indented further (e.g., 1st item of a list), consume Tab as a clean no-op so ugly leading
 * spaces are never inserted before the item's text. Mid-line Tab still inserts spaces normally.
 */
export function handleListFirstItemTabNoop(state: EditorState): boolean {
  const { selection } = state
  if (!selection.empty) return false
  const { $from } = selection
  if ($from.parentOffset !== 0 || $from.depth < 3) return false
  if ($from.parent.type !== markoraSchema.nodes.paragraph) return false
  const itemDepth = $from.depth - 1
  if (!isListItemNodeType($from.node(itemDepth).type)) return false
  return $from.index(itemDepth) === 0
}

/**
 * Typora `UserOp.moreIndent` parity for paragraphs immediately after a list:
 * Pressing Tab on a plain paragraph right after a list (`- item1`, plain para, `- item2`)
 * indents that paragraph into the preceding list item as an aligned continuation paragraph,
 * and seamlessly merges a following list of the same type back into one unified list!
 */
export function handleParagraphIndentIntoListCommand(
  state: EditorState,
  dispatch?: (tr: Transaction) => void
): boolean {
  const { selection } = state
  if (!selection.empty) return false
  const { $from } = selection
  if ($from.parent.type !== markoraSchema.nodes.paragraph) return false

  const blockDepth = $from.depth
  const parentDepth = blockDepth - 1
  const parentNode = $from.node(parentDepth)
  const blockIdx = $from.index(parentDepth)
  if (blockIdx <= 0) return false

  const prevSibling = parentNode.child(blockIdx - 1)
  if (!isListNodeType(prevSibling.type) || prevSibling.childCount === 0) return false

  if (!dispatch) return true

  const curPara = $from.parent
  const curParaFrom = $from.before(blockDepth)
  const curParaTo = $from.after(blockDepth)
  const prevListPos = curParaFrom - prevSibling.nodeSize
  const relOffset = $from.parentOffset

  // Rebuild prevSibling with `curPara` appended to its last list_item / task_item
  const mergedItems: PMNode[] = []
  let prefixSize = 1 // opening token of prevSibling list
  for (let i = 0; i < prevSibling.childCount - 1; i++) {
    const it = prevSibling.child(i)
    mergedItems.push(it)
    prefixSize += it.nodeSize
  }

  const lastItem = prevSibling.lastChild!
  const lastItemChildren: PMNode[] = []
  lastItem.forEach((c) => lastItemChildren.push(c))
  lastItemChildren.push(curPara)
  const updatedLastItem = lastItem.type.create(lastItem.attrs, lastItemChildren)
  mergedItems.push(updatedLastItem)

  // Exact cursor pos inside the newly appended `curPara`
  const nextCursorPos = prevListPos + prefixSize + 1 + lastItem.content.size + 1 + relOffset

  // If the immediately following sibling is a list of the SAME type, merge it seamlessly!
  let replaceTo = curParaTo
  if (blockIdx + 1 < parentNode.childCount) {
    const nextSibling = parentNode.child(blockIdx + 1)
    if (nextSibling.type === prevSibling.type) {
      nextSibling.forEach((it) => mergedItems.push(it))
      replaceTo = curParaTo + nextSibling.nodeSize
    }
  }

  const mergedList = prevSibling.type.create(prevSibling.attrs, mergedItems)
  const tr = state.tr.replaceWith(prevListPos, replaceTo, mergedList)
  tr.setSelection(TextSelection.create(tr.doc, Math.min(nextCursorPos, tr.doc.content.size)))
  dispatch(tr.scrollIntoView())
  return true
}

/**
 * Typora `UserOp.lessIndent` parity for Shift+Tab inside an indented continuation paragraph:
 * lifts the continuation paragraph cleanly back out of the list item to a flush-left paragraph.
 */
export function handleContinuationParagraphOutdentCommand(
  state: EditorState,
  dispatch?: (tr: Transaction) => void
): boolean {
  const { selection } = state
  if (!selection.empty) return false
  const { $from } = selection
  if ($from.depth < 3 || $from.parent.type !== markoraSchema.nodes.paragraph) return false
  const itemDepth = $from.depth - 1
  if (!isListItemNodeType($from.node(itemDepth).type)) return false
  if ($from.index(itemDepth) < 1) return false
  return liftContinuationParagraphOutOfList(state, dispatch)
}
