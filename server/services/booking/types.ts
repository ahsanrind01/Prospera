export interface TimeSlot {
  startAt: string; // ISO string
  endAt: string;   // ISO string
  available: boolean;
  resourceId?: string | null;
  reason?: string;
}

export interface BookingHoldRequest {
  serviceId: string;
  startAt: string; // ISO string
  resourceId?: string;
  customerName?: string;
  customerPhone?: string;
  priceQuoted?: number;
  holdDurationMinutes?: number; // default 10 min
  notes?: string;
}

export interface BookingConfirmationRequest {
  bookingId: string;
  customerName?: string;
  customerPhone?: string;
}

export interface AvailabilityQuery {
  serviceId: string;
  dateIso: string; // YYYY-MM-DD
  resourceId?: string;
  limit?: number;
}
