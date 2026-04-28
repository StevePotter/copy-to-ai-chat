import * as vscode from 'vscode';

const IDENTIFIER_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

async function resolveSelection(editor: vscode.TextEditor): Promise<vscode.Selection | null> {
    if (!editor.selection.isEmpty) { return editor.selection; }
    const wordRange = editor.document.getWordRangeAtPosition(editor.selection.active);
    return wordRange ? new vscode.Selection(wordRange.start, wordRange.end) : null;
}

async function resolveDefinitionLocation(
    doc: vscode.TextDocument,
    pos: vscode.Position
): Promise<{ uri: vscode.Uri; startLine: number; endLine: number } | null> {
    try {
        const defs = await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>(
            'vscode.executeDefinitionProvider', doc.uri, pos
        );
        if (!defs || defs.length === 0) { return null; }
        const def = defs[0];
        if ('targetUri' in def) {
            return {
                uri: def.targetUri,
                startLine: def.targetRange.start.line + 1,
                endLine: def.targetRange.end.line + 1,
            };
        }
        return {
            uri: def.uri,
            startLine: def.range.start.line + 1,
            endLine: def.range.end.line + 1,
        };
    } catch {
        return null;
    }
}

async function doCopy(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor) { return; }

    const doc = editor.document;
    const selection = await resolveSelection(editor);
    if (!selection) { return; }

    const trimmed = doc.getText(selection).trim();
    if (!trimmed) { return; }

    const config = vscode.workspace.getConfiguration('copyToLLM');
    const useRelativePath = config.get<boolean>('useRelativePath', true);

    const isIdentifier = IDENTIFIER_RE.test(trimmed);
    const isMultiLine = selection.start.line !== selection.end.line;

    let refUri = doc.uri;
    let startLine = selection.start.line + 1;
    let endLine = selection.end.line + 1;

    const followDefinition = config.get<boolean>('followDefinition', false);
    if (followDefinition && isIdentifier && !isMultiLine) {
        const def = await resolveDefinitionLocation(doc, selection.start);
        if (def) { ({ uri: refUri, startLine, endLine } = def); }
    }

    const filePath = useRelativePath
        ? vscode.workspace.asRelativePath(refUri, false)
        : refUri.fsPath;

    const lineRef = startLine === endLine ? `${startLine}` : `${startLine}-${endLine}`;

    const output = isMultiLine
        ? `\`\`\`${doc.languageId}\n# ${filePath}:${lineRef}\n${trimmed}\n\`\`\``
        : `\`${trimmed}\` (${filePath}:${lineRef})`;

    await vscode.env.clipboard.writeText(output);
    vscode.window.setStatusBarMessage(`$(clippy) Copied with reference — ${filePath}:${lineRef}`, 3000);
}

export function activate(context: vscode.ExtensionContext) {
    context.subscriptions.push(
        vscode.commands.registerCommand('copy-to-llm.copyWithReference', () => doCopy()),
    );
}

export function deactivate() {}
