/**
 * Parser da resposta do ACBr Monitor (porta de backend/src/services/fiscalResponse.ts).
 *
 * Lógica pura de regex/split — sem imports de Node/DB, roda no Workers sem alterações.
 */
export function parseFiscalResponse(message: string) {
    const sections = message.split(/(?=^\[)/m);
    const note = sections.find(section => /^\[NFE\d*\]/i.test(section.trim())) ?? '';
    const field = (text: string, name: string) =>
        text.match(new RegExp('^' + name + '=([^\\r\\n]+)', 'im'))?.[1]?.trim();
    const status = field(note, 'CStat');
    const accessKey = field(note, 'ChDFe') || field(note, 'ChNFe');
    const protocol = field(note, 'NProt');
    const xmlPath = field(sections.find(section => /^\[NFe_Arq/i.test(section.trim())) ?? '', 'Arquivo');
    const authorized = status === '100' && /^\d{44}$/.test(accessKey ?? '') && /^\d{15}$/.test(protocol ?? '');
    return { authorized, accessKey, protocol, xmlPath, rejected: Boolean(status && !['100', '103', '104', '105'].includes(status)) };
}
