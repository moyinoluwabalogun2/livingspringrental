
import { NextRequest, NextResponse } from 'next/server';

import {
  adminApiErrorResponse,
  requireServerAdmin,
} from '@/lib/serverAdminAuth';

import {
  initializePartnerRenewalPayment,
  STANDARD_LISTING_FEE_NAIRA,
} from '@/lib/paystack';

export const runtime = 'nodejs';

type Application = {
  reference?: string;
  email?: string;
  listingTitle?: string;
  reviewStatus?: string;
  paymentStatus?: string;
  published?: string;
  expiryDate?: string;
};

type Renewal = {
  status?: string;
  renewalNumber?: number;
  renewalCount?: number;
  paymentReference?: string;
  paymentUrl?: string;
};

type AppsScriptResult = {
  ok?: boolean;
  error?: string;
  duplicate?: boolean;
  application?: Application;
  renewal?: Renewal;
};

class RequestError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
    this.name = 'RequestError';
  }
}

function reply(
  payload: Record<string, unknown>,
  status = 200
) {
  return NextResponse.json(payload, {
    status,
    headers: {
      'Cache-Control': 'no-store',
    },
  });
}

function normalizeReference(value: unknown): string {
  const reference =
    typeof value === 'string'
      ? value.trim().toUpperCase()
      : '';

  if (!/^LS-\d{4}-\d+$/.test(reference)) {
    throw new RequestError(
      'Invalid application reference.',
      400
    );
  }

  return reference;
}

function upper(value: unknown): string {
  return typeof value === 'string'
    ? value.trim().toUpperCase()
    : '';
}

function count(value: unknown): number {
  const number = Number(value);

  return Number.isSafeInteger(number) && number >= 0
    ? number
    : 0;
}

async function callAppsScript(
  action: string,
  values: Record<string, unknown>
): Promise<AppsScriptResult> {
  const url =
    process.env.LISTING_APPLICATIONS_WEBHOOK_URL?.trim();

  const secret =
    process.env.LISTING_APPLICATIONS_WEBHOOK_SECRET?.trim();

  if (!url || !secret) {
    throw new RequestError(
      'Listing applications service is not configured.',
      503
    );
  }

  let response: Response;

  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        secret,
        action,
        ...values,
      }),
      cache: 'no-store',
      redirect: 'follow',
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new RequestError(
      'Listing applications service could not be reached.',
      502
    );
  }

  let result: AppsScriptResult;

  try {
    result = (await response.json()) as AppsScriptResult;
  } catch {
    throw new RequestError(
      'Listing applications service returned an invalid response.',
      502
    );
  }

  if (!response.ok || result.ok !== true) {
    console.error(
      'Renewal Apps Script action rejected:',
      action,
      result.error
    );

    throw new RequestError(
      result.error ||
        'Listing applications service rejected the request.',
      502
    );
  }

  return result;
}

export async function POST(request: NextRequest) {
  try {
    // Verify Firebase sign-in, allowed email,
    // and active Firestore admin role.
    await requireServerAdmin(request);

    let body: unknown;

    try {
      body = await request.json();
    } catch {
      return reply(
        {
          ok: false,
          error: 'Invalid JSON request.',
        },
        400
      );
    }

    if (
      !body ||
      typeof body !== 'object' ||
      Array.isArray(body)
    ) {
      return reply(
        {
          ok: false,
          error: 'Invalid renewal request.',
        },
        400
      );
    }

    const reference = normalizeReference(
      (body as Record<string, unknown>).reference
    );

    const propertyId =
      `partner-${reference.toLowerCase()}`;

    // Read the actual application and renewal status.
    // Never trust payment information sent by the browser.
    const state = await callAppsScript(
      'admin-renewal-state',
      { reference }
    );

    const application = state.application;
    const renewal = state.renewal;

    if (
      !application ||
      upper(application.reference) !== reference
    ) {
      throw new RequestError(
        'Application not found.',
        404
      );
    }

    if (
      upper(application.reviewStatus) !== 'APPROVED' ||
      upper(application.paymentStatus) !== 'PAID' ||
      upper(application.published) !== 'YES'
    ) {
      throw new RequestError(
        'Only paid, approved, published listings can be renewed.',
        409
      );
    }

    const expiry = Date.parse(
      application.expiryDate || ''
    );

    if (!Number.isFinite(expiry)) {
      throw new RequestError(
        'The listing has no valid expiry date.',
        409
      );
    }

    if (expiry > Date.now()) {
      throw new RequestError(
        'This listing has not expired yet.',
        409
      );
    }

    const status =
      upper(renewal?.status) || 'NOT REQUESTED';

    // Return an existing pending checkout.
    // Do not create a new one unnecessarily.
    if (status === 'PENDING') {
      if (
        !renewal?.paymentReference ||
        !renewal.paymentUrl
      ) {
        throw new RequestError(
          'An incomplete renewal is pending. Check the application record.',
          409
        );
      }

      return reply({
        ok: true,
        reused: true,
        propertyId,
        renewalNumber: renewal.renewalNumber,
        paymentReference: renewal.paymentReference,
        paymentUrl: renewal.paymentUrl,
        renewal,
      });
    }

    if (
      status === 'PAID' ||
      status === 'ACTIVATING'
    ) {
      throw new RequestError(
        'The renewal has already been paid or is being activated.',
        409
      );
    }

    if (
      status !== 'NOT REQUESTED' &&
      status !== 'ACTIVATED'
    ) {
      throw new RequestError(
        'The renewal requires review before another payment request.',
        409
      );
    }

    const email = application.email?.trim();
    const listingTitle =
      application.listingTitle?.trim();

    if (!email || !listingTitle) {
      throw new RequestError(
        'The applicant email or listing title is missing.',
        409
      );
    }

    const renewalNumber =
      Math.max(
        count(renewal?.renewalCount),
        count(renewal?.renewalNumber)
      ) + 1;

    // Reuse the Paystack renewal initializer
    // already present in lib/paystack.ts.
    const checkout =
      await initializePartnerRenewalPayment({
        email,
        applicationReference: reference,
        listingTitle,
        propertyId,
        renewalNumber,
      });

    // Existing Apps Script action:
    // stores the checkout and emails the owner.
    const saved = await callAppsScript(
      'admin-renewal-request',
      {
        reference,
        propertyId,
        renewalNumber,
        amount: STANDARD_LISTING_FEE_NAIRA,
        paymentReference: checkout.reference,
        paymentUrl: checkout.authorizationUrl,
      }
    );

    if (
      !saved.renewal?.paymentReference ||
      !saved.renewal.paymentUrl
    ) {
      throw new RequestError(
        'Checkout created but renewal record was not confirmed. Check the application before retrying.',
        502
      );
    }

    return reply({
      ok: true,
      reused: saved.duplicate === true,
      propertyId,
      renewalNumber:
        saved.renewal.renewalNumber ||
        renewalNumber,
      paymentReference:
        saved.renewal.paymentReference,
      paymentUrl: saved.renewal.paymentUrl,
      renewal: saved.renewal,
    });
  } catch (error) {
    if (error instanceof RequestError) {
      return reply(
        {
          ok: false,
          error: error.message,
        },
        error.status
      );
    }

    if (
      error instanceof Error &&
      error.message === 'PAYSTACK_NOT_CONFIGURED'
    ) {
      return reply(
        {
          ok: false,
          error: 'Paystack is not configured.',
        },
        503
      );
    }

    console.error(
      'Admin renewal request route failed:',
      error
    );

    return adminApiErrorResponse(
      error,
      'Could not request the renewal payment.'
    );
  }
}
