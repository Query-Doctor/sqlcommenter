package com.acme.shop;

import org.apache.ibatis.annotations.Select;

public interface PurchaseMapper {
  @Select("select count(*) from shop_purchase where status = #{status}")
  long countByStatus(String status);
}
