export type Supplier = "A" | "B";
export type SupplierStatus = "SUCCESS" | "FAILED";

export interface SupplierHotel {
  hotelId: string;
  name: string;
  price: number;
  city: string;
  commissionPct: number;
}

export interface Offer extends SupplierHotel {
  supplier: Supplier;
}

export interface Winner extends Offer {
  normalizedName: string;
}

export interface Hotel {
  name: string;
  price: number;
  commissionPct: number;
  supplier: "Supplier A" | "Supplier B";
}

export interface Aggregation {
  city: string;
  workflowId: string;
  runId: string;
  startedAt: number;
  supplierAStatus: SupplierStatus;
  supplierBStatus: SupplierStatus;
  offers: Offer[];
  winners: Winner[];
}

export interface CachedHotels {
  partial: boolean;
  hotels: Hotel[];
}

export interface WorkflowInput {
  city: string;
  supplierActivityTimeoutMs: number;
  storageActivityTimeoutMs: number;
  activityAttempts: number;
}
