
import type { Metadata } from 'next';
import Link from 'next/link';

import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Clock3,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';

import Navbar from '@/components/Navbar';
import Footer from '@/components/Footer';

import {
  STANDARD_LISTING_FEE_KOBO,
  verifyPaystackTransaction,
} from '@/lib/paystack';

import styles from './page.module.css';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Payment Status | Living Spring',
  description: 'Check your Living Spring listing payment status.',
  robots: {
    index: false,
    follow: false,
  },
};

type CallbackSearchParams = {
  reference?: string | string[];
  trxref?: string | string[];
};

type PaymentPurpose = 'initial-listing' | 'renewal';

type PaymentStatus =
  | 'success'
  | 'pending'
  | 'failed'
  | 'invalid'
  | 'unavailable'
  | 'missing';

type PaymentResult = {
  status: PaymentStatus;
  reference: string;
  applicationReference?: string;
  purpose?: PaymentPurpose;
  testMode?: boolean;
};

type PaymentMetadata = {
  paymentPurpose?: unknown;
  applicationReference?: unknown;
  propertyId?: unknown;
  renewalNumber?: unknown;
  packageId?: unknown;
  packageFee?: unknown;
  durationDays?: unknown;
  source?: unknown;
};

function singleValue(
  value: string | string[] | undefined
): string {
  return (
    Array.isArray(value)
      ? value[0]
      : value ?? ''
  ).trim();
}

function parseMetadata(value: unknown): PaymentMetadata {
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value);

      return parsed &&
        typeof parsed === 'object' &&
        !Array.isArray(parsed)
        ? (parsed as PaymentMetadata)
        : {};
    } catch {
      return {};
    }
  }

  return value &&
    typeof value === 'object' &&
    !Array.isArray(value)
    ? (value as PaymentMetadata)
    : {};
}

function validPaymentMetadata(
  reference: string,
  metadata: PaymentMetadata
): {
  applicationReference: string;
  purpose: PaymentPurpose;
} | null {
  const applicationReference =
    typeof metadata.applicationReference === 'string'
      ? metadata.applicationReference.trim().toUpperCase()
      : '';

  const purpose =
    metadata.paymentPurpose === 'renewal'
      ? 'renewal'
      : 'initial-listing';

  if (
    !/^LS-\d{4}-\d+$/.test(applicationReference) ||
    metadata.source !== 'living-spring-list-with-us' ||
    (
      metadata.paymentPurpose != null &&
      metadata.paymentPurpose !== 'initial-listing' &&
      metadata.paymentPurpose !== 'renewal'
    ) ||
    (
      metadata.packageFee != null &&
      Number(metadata.packageFee) !== 20_000
    ) ||
    (
      metadata.durationDays != null &&
      Number(metadata.durationDays) !== 30
    )
  ) {
    return null;
  }

  if (purpose === 'renewal') {
    const renewalNumber = Number(
      metadata.renewalNumber
    );

    const propertyId =
      typeof metadata.propertyId === 'string'
        ? metadata.propertyId.trim().toLowerCase()
        : '';

    if (
      metadata.packageId !== 'standard-renewal' ||
      !Number.isSafeInteger(renewalNumber) ||
      renewalNumber < 1 ||
      propertyId !==
        `partner-${applicationReference.toLowerCase()}` ||
      !reference.startsWith(
        `${applicationReference}-R${renewalNumber}-`
      )
    ) {
      return null;
    }
  } else if (
    metadata.packageId !== 'standard' ||
    !reference.startsWith(
      `${applicationReference}-`
    )
  ) {
    return null;
  }

  return {
    applicationReference,
    purpose,
  };
}

async function checkPayment(
  reference: string
): Promise<PaymentResult> {
  if (!reference) {
    return {
      status: 'missing',
      reference,
    };
  }

  /*
   * Living Spring transaction references
   * are generated in lib/paystack.ts.
   */
  if (
    !/^LS-\d{4}-\d+-(?:R[1-9]\d*-)?\d{10,17}$/.test(
      reference
    )
  ) {
    return {
      status: 'invalid',
      reference,
    };
  }

  try {
    /*
     * Server-side verification.
     *
     * This page does NOT mark the
     * application as paid.
     *
     * Payment recording is handled
     * separately by the Paystack webhook.
     */
    const transaction =
      await verifyPaystackTransaction(reference);

    const transactionMetadata =
      parseMetadata(transaction.metadata);

    const details = validPaymentMetadata(
      reference,
      transactionMetadata
    );

    if (
      transaction.reference !== reference ||
      transaction.amount !==
        STANDARD_LISTING_FEE_KOBO ||
      transaction.currency !== 'NGN' ||
      !details
    ) {
      return {
        status: 'invalid',
        reference,
      };
    }

    const status =
      transaction.status.trim().toLowerCase();

    const paymentStatus: PaymentStatus =
      status === 'success'
        ? 'success'
        : ['failed', 'abandoned', 'reversed'].includes(
              status
            )
          ? 'failed'
          : 'pending';

    return {
      status: paymentStatus,
      reference,
      applicationReference:
        details.applicationReference,
      purpose: details.purpose,

      testMode:
        transaction.domain.toLowerCase() === 'test' ||
        process.env.PAYSTACK_SECRET_KEY?.startsWith(
          'sk_test_'
        ) === true,
    };
  } catch (error) {
    console.error(
      'Living Spring payment status check failed:',
      error
    );

    return {
      status: 'unavailable',
      reference,
    };
  }
}

export default async function PaymentCallbackPage({
  searchParams,
}: {
  searchParams: Promise<CallbackSearchParams>;
}) {
  const query = await searchParams;

  const reference =
    singleValue(query.reference) ||
    singleValue(query.trxref);

  const payment = await checkPayment(reference);

  const succeeded = payment.status === 'success';
  const pending = payment.status === 'pending';
  const failed = payment.status === 'failed';

  const Icon = succeeded
    ? CheckCircle2
    : pending
      ? Clock3
      : AlertCircle;

  const title = succeeded
    ? 'Paystack has confirmed your payment'
    : pending
      ? 'Your payment is still being confirmed'
      : failed
        ? 'This payment was not completed'
        : payment.status === 'missing'
          ? 'No payment reference was provided'
          : payment.status === 'invalid'
            ? 'We could not validate this payment'
            : 'We could not check your payment right now';

  const description = succeeded
    ? 'Your payment was verified directly with Paystack. Living Spring records payment and enables publication separately through its secure notification system. Please do not pay again.'
    : pending
      ? 'Paystack has not confirmed a successful payment yet. Bank transfers can take time to reflect. Do not make another payment while this transaction is being checked.'
      : failed
        ? 'Paystack does not show a successful payment for this transaction. If you believe money was sent, contact Living Spring with your reference before trying again.'
        : payment.status === 'missing'
          ? 'Please use the payment link Living Spring emailed to you. The return link did not contain a transaction reference.'
          : payment.status === 'invalid'
            ? 'The transaction details do not match a valid Living Spring listing payment. Please contact Living Spring if you have been charged.'
            : 'Payment verification is temporarily unavailable. This does not mean your payment failed. Keep your reference and check again.';

  return (
    <>
      <Navbar />

      <main className={styles.page}>
        <section
          className={`${styles.card} ${
            succeeded
              ? styles.success
              : pending
                ? styles.pending
                : styles.warning
          }`}
          aria-labelledby="payment-status-title"
        >
          <div
            className={styles.statusIcon}
            aria-hidden="true"
          >
            <Icon
              size={32}
              strokeWidth={2}
            />
          </div>

          <span className={styles.eyebrow}>
            Living Spring · Payment status
          </span>

          <h1 id="payment-status-title">
            {title}
          </h1>

          <p className={styles.description}>
            {description}
          </p>

          {payment.testMode && (
            <p className={styles.testNotice}>
              Test transaction — this is not a live payment.
            </p>
          )}

          {payment.reference && (
            <div className={styles.details}>
              <div>
                <span>Paystack reference</span>
                <strong>
                  {payment.reference}
                </strong>
              </div>

              {payment.applicationReference && (
                <div>
                  <span>
                    Application reference
                  </span>
                  <strong>
                    {payment.applicationReference}
                  </strong>
                </div>
              )}

              {payment.purpose && (
                <div>
                  <span>
                    Payment type
                  </span>
                  <strong>
                    {payment.purpose === 'renewal'
                      ? 'Listing renewal'
                      : 'New property listing'}
                  </strong>
                </div>
              )}
            </div>
          )}

          <div className={styles.actions}>
            {payment.reference &&
              ['pending', 'unavailable'].includes(
                payment.status
              ) && (
                <form
                  action="/payment/callback"
                  method="get"
                >
                  <input
                    type="hidden"
                    name="reference"
                    value={payment.reference}
                  />

                  <button
                    className={styles.primaryButton}
                    type="submit"
                  >
                    <RefreshCw
                      size={17}
                      aria-hidden="true"
                    />
                    Check payment status again
                  </button>
                </form>
              )}

            <Link
              href="/properties"
              className={styles.secondaryButton}
            >
              Browse properties
              <ArrowRight
                size={17}
                aria-hidden="true"
              />
            </Link>
          </div>

          <div className={styles.helpNotice}>
            <ShieldCheck
              size={19}
              aria-hidden="true"
            />

            <p>
              A Paystack return page does not publish a
              listing. Living Spring verifies payment
              records separately before the admin can
              publish. If your payment is successful but
              the application still shows pending,
              please contact Living Spring with your
              references.
            </p>
          </div>
        </section>
      </main>

      <Footer />
    </>
  );
}
