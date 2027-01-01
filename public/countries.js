// Currency used in each country (ISO 3166 and ISO 4217 codes).
const BY_CURRENCY = {
  USD: 'US AS BQ EC FM GU IO MH MP PR PW SV TC TL UM VG VI PA', EUR: 'AD AT AX BE BG BL CY DE EE ES FI FR GF GP GR HR IE IT LT LU LV MC ME MF MQ MT NL PM PT RE SI SK SM TF VA XK YT',
  GBP: 'GB GG IM JE', AUD: 'AU CC CX KI NF NR TV HM', NZD: 'NZ CK NU PN TK', DKK: 'DK FO GL', NOK: 'NO SJ BV', CHF: 'CH LI', XOF: 'BF BJ CI GW ML NE SN TG', XAF: 'CF CG CM GA GQ TD',
  XCD: 'AG AI DM GD KN LC MS VC', XPF: 'NC PF WF', XCG: 'CW SX', ILS: 'IL PS', MAD: 'MA EH', ZAR: 'ZA', INR: 'IN BT', CAD: 'CA', JPY: 'JP', CNY: 'CN', HKD: 'HK', SGD: 'SG', AED: 'AE', AFN: 'AF', ALL: 'AL', AMD: 'AM', AOA: 'AO', ARS: 'AR', AWG: 'AW', AZN: 'AZ',
  BAM: 'BA', BBD: 'BB', BDT: 'BD', BHD: 'BH', BIF: 'BI', BMD: 'BM', BND: 'BN', BOB: 'BO', BRL: 'BR', BSD: 'BS', BWP: 'BW', BYN: 'BY', BZD: 'BZ', CDF: 'CD', CLP: 'CL', COP: 'CO', CRC: 'CR', CUP: 'CU', CVE: 'CV', CZK: 'CZ', DJF: 'DJ', DOP: 'DO', DZD: 'DZ',
  EGP: 'EG', ERN: 'ER', ETB: 'ET', FJD: 'FJ', FKP: 'FK', GEL: 'GE', GHS: 'GH', GIP: 'GI', GMD: 'GM', GNF: 'GN', GTQ: 'GT', GYD: 'GY', HNL: 'HN', HTG: 'HT', HUF: 'HU', IDR: 'ID', IQD: 'IQ', IRR: 'IR', ISK: 'IS', JMD: 'JM', JOD: 'JO', KES: 'KE', KGS: 'KG', KHR: 'KH', KMF: 'KM', KPW: 'KP', KRW: 'KR', KWD: 'KW', KYD: 'KY', KZT: 'KZ',
  LAK: 'LA', LBP: 'LB', LKR: 'LK', LRD: 'LR', LSL: 'LS', LYD: 'LY', MDL: 'MD', MGA: 'MG', MKD: 'MK', MMK: 'MM', MNT: 'MN', MOP: 'MO', MRU: 'MR', MUR: 'MU', MVR: 'MV', MWK: 'MW', MXN: 'MX', MYR: 'MY', MZN: 'MZ', NAD: 'NA', NGN: 'NG', NIO: 'NI', NPR: 'NP', OMR: 'OM', PEN: 'PE', PGK: 'PG', PHP: 'PH', PKR: 'PK', PLN: 'PL', PYG: 'PY',
  QAR: 'QA', RON: 'RO', RSD: 'RS', RUB: 'RU', RWF: 'RW', SAR: 'SA', SBD: 'SB', SCR: 'SC', SDG: 'SD', SEK: 'SE', SHP: 'SH', SLE: 'SL', SOS: 'SO', SRD: 'SR', SSP: 'SS', STN: 'ST', SYP: 'SY', SZL: 'SZ', THB: 'TH', TJS: 'TJ', TMT: 'TM', TND: 'TN', TOP: 'TO', TRY: 'TR', TTD: 'TT', TWD: 'TW', TZS: 'TZ', UAH: 'UA', UGX: 'UG', UYU: 'UY', UZS: 'UZ', VES: 'VE', VND: 'VN', VUV: 'VU', WST: 'WS', YER: 'YE', ZMW: 'ZM', ZWG: 'ZW',
};
export const currencyOf = Object.fromEntries(Object.entries(BY_CURRENCY).flatMap(([c, list]) => list.split(' ').map(k => [k, c])));
const names = new Intl.DisplayNames(['en'], { type: 'region' });
export const countries = Object.entries(currencyOf).map(([k, c]) => [k, `${names.of(k)} (${c})`]).sort((a, b) => a[1].localeCompare(b[1]));
