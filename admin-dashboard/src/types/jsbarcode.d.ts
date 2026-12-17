declare module 'jsbarcode' {
  interface JsBarcodeOptions {
    format?: string;
    width?: number;
    height?: number;
    displayValue?: boolean;
    margin?: number;
    fontSize?: number;
    textMargin?: number;
    background?: string;
    lineColor?: string;
  }

  export default function JsBarcode(
    element: Element | string,
    data: string,
    options?: JsBarcodeOptions
  ): void;
}
